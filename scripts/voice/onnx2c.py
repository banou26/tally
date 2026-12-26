# Lower the fixed DPDFNet2 graph to C. Both spec and state are updated in place.
# Run from build.py with the optimized graph and a temporary output directory.
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper

src, out = sys.argv[1:3]
g = onnx.load(src).graph
out = Path(out)
out.mkdir(exist_ok=True)
C = {i.name: numpy_helper.to_array(i) for i in g.initializer}
SH = {
    v.name: tuple(d.dim_value for d in v.type.tensor_type.shape.dim)
    for v in [*g.value_info, *g.input, *g.output]
}
SH |= {k: v.shape for k, v in C.items()}

IN, STATE = [i.name for i in g.input]
OUT, STATE_OUT = [o.name for o in g.output]
W, wn = [], 0  # the weights, every block at a multiple of 16 bytes


def size(shape):
    return int(np.prod(shape, dtype=int))


def weights(a):
    global wn
    a = np.asarray(a, np.float32).reshape(-1)
    at = wn
    W.append(np.pad(a, (0, -len(a) % 4)))
    wn += len(W[-1])
    return f"(w + {at})"


ptr = {IN: ("spec", 0), STATE: ("state", 0)}
# Tensor aliases share a root allocation. Keep its first and last use across all aliases.
life = {}
code = []


def pointer(x, plus=0):
    if x in C:
        return weights(C[x])
    r, o = ptr[x]
    if r in ("spec", "state"):
        return f"({r} + {o + plus})"
    return lambda: f"(a + {place[r]} + {o + plus})"


def emit(i, reads, writes, make):
    """`make` returns the C once every buffer has its place."""
    for x in reads + writes:
        if x in ptr and ptr[x][0] not in ("spec", "state"):
            r = ptr[x][0]
            life[r] = (life.get(r, (i, i))[0], i)
    code.append(make)


def new(x):
    ptr[x] = (x, 0)


def alias(x, y, plus=0):
    r, o = ptr[y]
    ptr[x] = (r, o + plus)


def resolve(value):
    return value() if callable(value) else value


def call(name, *args):
    # Capture this graph step's arguments now, resolving scratch offsets after buffer allocation.
    return lambda: f"{name}({', '.join(str(resolve(arg)) for arg in args)});"


def nest(shape, y, ys, xs, expr):
    """Loops over `shape`. y and each of xs is (pointer, strides, offset); expr gets the element texts."""
    dims = [(k, n) for k, n in enumerate(shape) if n != 1]

    def make():
        idx = lambda p, st, o: (
            f"{resolve(p)}[{o}" + "".join(f" + i{k} * {st[k]}" for k, _ in dims if st[k]) + "]"
        )
        return (
            "".join(f"for (int i{k} = 0; i{k} < {n}; i{k}++) " for k, n in dims)
            + f"{idx(y, *ys)} = {expr(*[idx(p, st, o) for p, st, o in xs])};"
        )

    return make


def strides(s):
    r, n = [], 1
    for d in reversed(s):
        r.insert(0, n)
        n *= d
    return r


def over(s, to):  # strides of a tensor of shape s when it is spread over the shape `to`
    s = (1,) * (len(to) - len(s)) + tuple(s)
    return [0 if d == 1 else k for d, k in zip(s, strides(s))]


for i, n in enumerate(g.node):
    op, I, O = n.op_type, list(n.input), n.output[0]
    at = {a.name: onnx.helper.get_attribute_value(a) for a in n.attribute}
    s = SH[O]
    x = I[0] if I else None
    xs = SH.get(x)
    if op in ("Reshape", "Squeeze", "Unsqueeze", "Flatten"):
        alias(O, x)
        continue
    if op == "Transpose":
        a = [d for d in range(len(xs)) if xs[d] != 1]
        b = [d for d in at["perm"] if xs[d] != 1]
        if a == b:
            alias(O, x)
            continue
        px = pointer(x)
        new(O)
        if len(a) == 2:
            emit(
                i,
                [x],
                [O],
                call("transpose", px, xs[a[0]], xs[a[1]], pointer(O)),
            )
        else:
            st = strides(xs)
            emit(
                i,
                [x],
                [O],
                nest(s, pointer(O), (strides(s), 0), [(px, [st[d] for d in at["perm"]], 0)], lambda v: v),
            )
        continue
    if op in ("Slice", "Gather", "Split"):
        parts = []
        if op == "Slice":
            ax = C[I[3]].tolist() if len(I) > 3 and I[3] else range(len(C[I[1]]))
            step = C[I[4]].tolist() if len(I) > 4 else [1] * len(C[I[1]])
            off, st = 0, strides(xs)
            for b, a, t in zip(C[I[1]].tolist(), ax, step):
                b = b + xs[a] if b < 0 else b
                off += b * st[a]
                assert t == 1
            parts = [(O, s, st, off)]
        elif op == "Gather":
            a = at["axis"]
            st = strides(xs)
            parts = [(O, s, st[:a] + st[a + 1 :], int(C[I[1]]) * st[a])]
        else:
            a = at["axis"] % len(xs)
            st = strides(xs)
            k = 0
            for y, d in zip(n.output, C[I[1]].tolist()):
                parts.append((y, SH[y], st, k * st[a]))
                k += d
        for y, sh, st, off in parts:
            if [k for k, d in zip(st, sh) if d != 1] == [k for k, d in zip(strides(sh), sh) if d != 1]:
                alias(y, x, off)
                continue
            px = pointer(x)
            new(y)
            emit(i, [x], [y], nest(sh, pointer(y), (strides(sh), 0), [(px, st, off)], lambda v: v))
        continue
    if op == "Concat":
        if O == STATE_OUT:
            ptr[O] = ("state", 0)
        else:
            new(O)
        a = at["axis"] % len(s)
        st = strides(s)
        k = 0
        for y in I:
            flat = all(d == 1 for d in s[:a])
            emit(
                i,
                [y],
                [] if O == STATE_OUT else [O],
                call("memcpy", pointer(O, k * st[a]), pointer(y), 4 * size(SH[y]))
                if flat
                else nest(SH[y], pointer(O), (st, k * st[a]), [(pointer(y), strides(SH[y]), 0)], lambda v: v),
            )
            k += SH[y][a]
        continue
    ps = {y: pointer(y) for y in I if y and y in ptr}
    new(O)
    py = pointer(O)
    if op in ("Add", "Sub", "Mul", "Div") or op == "Pow":
        ops = {"Add": "+", "Sub": "-", "Mul": "*", "Div": "/"}
        xs_ = []
        for y in I:
            xs_.append(
                (None, None, repr(float(C[y].reshape(-1)[0])) + "f")
                if y in C and C[y].size == 1
                else (ps.get(y) or pointer(y), over(SH[y], s), 0)
            )
        if op == "Pow":
            assert float(C[I[1]].item()) == 2
            emit(i, [x], [O], nest(s, py, (strides(s), 0), [xs_[0]], lambda v: f"{v} * {v}"))
            continue
        live = [z for z in xs_ if z[0]]
        full = [
            z
            for z in live
            if [k for k, d in zip(z[1], s) if d != 1] == [k for k, d in zip(strides(s), s) if d != 1]
        ]

        def expr(*v, xs_=xs_, o=ops[op]):
            v = list(v)
            a, b = [v.pop(0) if z[0] else z[2] for z in xs_]
            return f"{a} {o} {b}"

        if len(full) == len(live):
            emit(
                i,
                [y for y in I if y in ptr],
                [O],
                nest((size(s),), py, ([1], 0), [(z[0], [1], 0) for z in live], expr),
            )
        else:
            emit(i, [y for y in I if y in ptr], [O], nest(s, py, (strides(s), 0), live, expr))
    elif op in ("Sigmoid", "Tanh", "Relu"):
        function = {"Sigmoid": "sigmoid", "Tanh": "tanh_", "Relu": "relu"}[op]
        emit(i, [x], [O], call(function, ps[x], size(s), py))
    elif op in ("Sqrt", "Log"):
        emit(
            i,
            [x],
            [O],
            nest(
                (size(s),),
                py,
                ([1], 0),
                [(ps[x], [1], 0)],
                lambda v, f={"Sqrt": "__builtin_sqrtf", "Log": "log_"}[op]: f"{f}({v})",
            ),
        )
    elif op == "ReduceSum":
        a = int(C[I[1]].reshape(-1)[0]) % len(xs)
        st = strides(xs)
        rest = st[:a] + st[a + 1 :]
        assert not at.get("keepdims", 1)
        emit(
            i,
            [x],
            [O],
            nest(
                s,
                py,
                (strides(s), 0),
                [(ps[x], rest, k * st[a]) for k in range(xs[a])],
                lambda *v: " + ".join(v),
            ),
        )
    elif op == "Gemm":
        assert at.get("alpha", 1) == 1 and at.get("beta", 1) == 1 and not at.get("transA", 0)
        m = C[I[1]]
        m = m.T if at.get("transB", 0) else m
        K, M = m.shape
        assert M % 8 == 0
        w = weights(m.reshape(K, M // 8, 8).transpose(1, 0, 2))
        emit(i, [x], [O], call("gemm", ps[x], xs[0], K, M, w, weights(C[I[2]]), py))
    elif op == "MatMul":  # groups: [1, G, 1, K] x [G, K, M]
        G, K, M = SH[I[1]]
        m = C[I[1]]
        pad = -M % 8
        m = np.pad(m, ((0, 0), (0, 0), (0, pad)))
        Mp = M + pad
        w = weights(np.stack([q.reshape(K, Mp // 8, 8).transpose(1, 0, 2) for q in m]))
        emit(
            i,
            [x],
            [O],
            lambda px=ps[x], py=py, w=w, G=G, K=K, M=M, Mp=Mp: (
                f"for (int i = 0; i < {G}; i++) "
                + (
                    f"gemm({resolve(px)} + i * {K}, 1, {K}, {M}, {w} + i * {K * M}, 0, {resolve(py)} + i * {M});"
                    if M == Mp
                    else f"{{ float t[{Mp}] __attribute__((aligned(16))); gemm({resolve(px)} + i * {K}, 1, {K}, {Mp}, {w} + i * {K * Mp}, 0, t); memcpy({resolve(py)} + i * {M}, t, {4 * M}); }}"
                )
            ),
        )
    elif op == "Conv":
        w = C[I[1]]
        b = weights(C[I[2]]) if len(I) > 2 else "0"
        OC, IC, KH, KW = w.shape
        _, CI, H, F = xs
        st = at["strides"]
        pd = at["pads"]
        assert H == KH and pd[0] == pd[2] == 0
        if at["group"] == CI and IC == 1 and CI > 1:
            assert KW in (1, 3)
            mk = call("depthwise", ps[x], CI, F, weights(w), KW, st[1], b, py)
        elif KH == KW == 1 and OC % 4 == 0 and F % 8 == 0:
            packed = weights(w.reshape(OC // 4, 4, IC).transpose(0, 2, 1))
            mk = call("pointwise", ps[x], CI, F, packed, b, OC, py)
        else:
            assert st == [1, 1] and F % 16 == 0 and at["group"] == 1
            mk = call("conv", ps[x], CI, H, F, weights(w), OC, KW, pd[1], b, py)
        emit(i, [x], [O], mk)
    elif op == "GRU":
        T, _, In = xs
        H = at["hidden_size"]
        assert at["linear_before_reset"] == 1 and at["direction"] == b"bidirectional" and not np.any(C[I[5]])

        def pack_gru(m, width=H):
            return weights(
                np.stack([q.T.reshape(q.shape[1], 3 * width // 8, 8).transpose(1, 0, 2) for q in m])
            )

        w, r, b = pack_gru(C[I[1]]), pack_gru(C[I[2]]), weights(C[I[3]])
        emit(i, [x], [O], call("gru2", ps[x], T, In, H, w, r, b, py))
    elif op == "LayerNormalization":
        ncols = s[-1]
        a, b = weights(C[I[1]]), weights(C[I[2]])
        emit(i, [x], [O], call("layernorm", ps[x], size(s) // ncols, ncols, a, b, f"{at['epsilon']}f", py))
    elif op == "Pad":
        N = xs[-1]
        assert size(xs) == N and s[-1] == N + 1
        emit(
            i,
            [x],
            [O],
            lambda px=ps[x], py=py, N=N: (
                f"memcpy({resolve(py)}, {resolve(px)}, {4 * N}); {resolve(py)}[{N}] = {resolve(px)}[{N - 2}];"
            ),
        )
    else:
        raise SystemExit("no " + op)
# Buffers whose times do not overlap share memory: first fit, largest first.
last = len(g.node)
r = ptr[OUT][0]
life[r] = (life[r][0], last)
place, taken = {}, []
for r in sorted(life, key=lambda r: -size(SH[r])):
    n, (a, b) = -(-size(SH[r]) // 4) * 4, life[r]
    at_ = 0
    for o, m, c, d in sorted(t for t in taken if not (t[3] < a or t[2] > b)):
        if at_ + n <= o:
            break
        at_ = max(at_, o + m)
    place[r] = at_
    taken.append((at_, n, a, b))
arena = max(o + n for o, n, _, _ in taken)
data = np.concatenate(W)
lines = [c() for c in code]
(out / "model.c").write_text(
    f"""// Made by onnx2c.py from {Path(src).name}. {len(lines)} steps.
#include "kernels.h"
static float a[{arena}] __attribute__((aligned(16))), w[{wn}] __attribute__((aligned(16))), spec[{size(SH[IN])}] __attribute__((aligned(16))), state[{size(SH[STATE])}] __attribute__((aligned(16)));
static void run_model(void) {{
"""
    + "\n".join("  " + l for l in lines)
    + f"\n  memcpy(spec, {resolve(pointer(OUT))}, {4 * size(SH[OUT])});\n}}\n"
)
half = data.astype("<f2")
assert np.isfinite(half).all()
half.tofile(out / "weights.bin")
print(
    f"{len(lines)} steps, working memory {arena * 4 / 1024:.0f} KB, weights {wn} = {half.nbytes / 1e6:.2f} MB"
)

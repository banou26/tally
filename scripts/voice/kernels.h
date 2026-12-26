// The few operations a small streaming speech model needs, in WebAssembly SIMD. Everything is float32 and every
// shape is known when the C is generated.
#include <wasm_simd128.h>
#ifdef RELAXED
#define MA(a, b, c) wasm_f32x4_relaxed_madd(b, c, a)
#else
#define MA(a, b, c) wasm_f32x4_add(a, wasm_f32x4_mul(b, c))
#endif
#define LD wasm_v128_load
#define ST wasm_v128_store
#define SP wasm_v128_load32_splat
#define F4 wasm_f32x4_splat
typedef v128_t v4;
#define memcpy __builtin_memcpy // becomes memory.copy
static inline v4 vexp(v4 x) {   // relative error about 1e-7
  x = wasm_f32x4_min(wasm_f32x4_max(x, F4(-87.f)), F4(88.f));
  v4 n = wasm_f32x4_nearest(wasm_f32x4_mul(x, F4(1.44269504f))),
     r = MA(MA(x, n, F4(-.693359375f)), n, F4(2.12194440e-4f));
  v4 p = MA(F4(1.3981999e-3f), r, F4(1.9875691e-4f));
  p = MA(F4(8.3334519e-3f), p, r);
  p = MA(F4(4.1665795e-2f), p, r);
  p = MA(F4(1.6666665e-1f), p, r);
  p = MA(F4(.5f), p, r);
  p = MA(F4(1.f), p, r);
  p = MA(F4(1.f), p, r);
  return wasm_f32x4_mul(p,
                        wasm_i32x4_shl(wasm_i32x4_add(wasm_i32x4_trunc_sat_f32x4(n), wasm_i32x4_splat(127)), 23));
}
static inline v4 vsig(v4 x) { return wasm_f32x4_div(F4(1.f), wasm_f32x4_add(F4(1.f), vexp(wasm_f32x4_neg(x)))); }
static inline v4 vtanh(v4 x) {
  v4 e = vexp(wasm_f32x4_add(x, x));
  return wasm_f32x4_div(wasm_f32x4_sub(e, F4(1.f)), wasm_f32x4_add(e, F4(1.f)));
}
#define EACH(name, op)                                                                                           \
  static void name(const float *x, int n, float *y) {                                                            \
    int i = 0;                                                                                                   \
    for (; i + 4 <= n; i += 4)                                                                                   \
      ST(y + i, op(LD(x + i)));                                                                                  \
    if (i < n) {                                                                                                 \
      float t[4] = {0};                                                                                          \
      for (int k = i; k < n; k++)                                                                                \
        t[k - i] = x[k];                                                                                         \
      ST(t, op(LD(t)));                                                                                          \
      for (int k = i; k < n; k++)                                                                                \
        y[k] = t[k - i];                                                                                         \
    }                                                                                                            \
  }
EACH(sigmoid, vsig) EACH(tanh_, vtanh) static void relu(const float *x, int n, float *y) {
  for (int i = 0; i < n; i++)
    y[i] = x[i] > 0 ? x[i] : 0;
}
/** y[B][M] = x[B][K] * P + c. P is the K x M matrix in panels of 8 columns. */
static void gemm(const float *x, int B, int K, int M, const float *P, const float *c, float *y) {
  int b = 0;
  for (; b + 4 <= B; b += 4)
    for (int m = 0; m < M; m += 8) {
      const float *p = P + m * K, *x0 = x + b * K, *x1 = x0 + K, *x2 = x1 + K, *x3 = x2 + K;
      v4 c0 = c ? LD(c + m) : F4(0), c1 = c ? LD(c + m + 4) : F4(0), a0 = c0, a1 = c1, b0 = c0, b1 = c1, d0 = c0,
         d1 = c1, e0 = c0, e1 = c1;
      for (int k = 0; k < K; k++, p += 8) {
        v4 u = LD(p), w = LD(p + 4), s = SP(x0 + k);
        a0 = MA(a0, s, u);
        a1 = MA(a1, s, w);
        s = SP(x1 + k);
        b0 = MA(b0, s, u);
        b1 = MA(b1, s, w);
        s = SP(x2 + k);
        d0 = MA(d0, s, u);
        d1 = MA(d1, s, w);
        s = SP(x3 + k);
        e0 = MA(e0, s, u);
        e1 = MA(e1, s, w);
      }
      float *q = y + b * M + m;
      ST(q, a0);
      ST(q + 4, a1);
      q += M;
      ST(q, b0);
      ST(q + 4, b1);
      q += M;
      ST(q, d0);
      ST(q + 4, d1);
      q += M;
      ST(q, e0);
      ST(q + 4, e1);
    }
  for (; b < B; b++) {
    const float *X = x + b * K;
    int m = 0;
    for (; m + 32 <= M; m += 32) {
      const float *p0 = P + m * K, *p1 = p0 + 8 * K, *p2 = p1 + 8 * K, *p3 = p2 + 8 * K;
      v4 a[8];
      for (int i = 0; i < 8; i++)
        a[i] = c ? LD(c + m + 4 * i) : F4(0);
      v4 a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7];
      for (int k = 0; k < K; k++) {
        v4 s = SP(X + k);
        int i = 8 * k;
        a0 = MA(a0, s, LD(p0 + i));
        a1 = MA(a1, s, LD(p0 + i + 4));
        a2 = MA(a2, s, LD(p1 + i));
        a3 = MA(a3, s, LD(p1 + i + 4));
        a4 = MA(a4, s, LD(p2 + i));
        a5 = MA(a5, s, LD(p2 + i + 4));
        a6 = MA(a6, s, LD(p3 + i));
        a7 = MA(a7, s, LD(p3 + i + 4));
      }
      float *q = y + b * M + m;
      ST(q, a0);
      ST(q + 4, a1);
      ST(q + 8, a2);
      ST(q + 12, a3);
      ST(q + 16, a4);
      ST(q + 20, a5);
      ST(q + 24, a6);
      ST(q + 28, a7);
    }
    for (; m < M; m += 8) {
      const float *p = P + m * K;
      v4 a0 = c ? LD(c + m) : F4(0), a1 = c ? LD(c + m + 4) : F4(0);
      for (int k = 0; k < K; k++, p += 8) {
        v4 s = SP(X + k);
        a0 = MA(a0, s, LD(p));
        a1 = MA(a1, s, LD(p + 4));
      }
      ST(y + b * M + m, a0);
      ST(y + b * M + m + 4, a1);
    }
  }
}
/** y[O][F] = Q * x[K][F] + b, a 1 x 1 convolution. Q holds the O x K weights as [O / 4][K][4]. F is a multiple
 * of 8. */
static void pointwise(const float *x, int K, int F, const float *Q, const float *b, int O, float *y) {
  static float t[1024 * 8] __attribute__((aligned(16)));
  for (int f = 0; f < F; f += 8) {
    for (int k = 0; k < K; k++) {
      ST(t + 8 * k, LD(x + k * F + f));
      ST(t + 8 * k + 4, LD(x + k * F + f + 4));
    }
    for (int o = 0; o < O; o += 4) {
      const float *q = Q + o * K, *p = t;
      v4 a0 = F4(b ? b[o] : 0), a1 = a0, b0 = F4(b ? b[o + 1] : 0), b1 = b0, d0 = F4(b ? b[o + 2] : 0), d1 = d0,
         e0 = F4(b ? b[o + 3] : 0), e1 = e0;
      for (int k = 0; k < K; k++, p += 8, q += 4) {
        v4 u = LD(p), w = LD(p + 4), s = SP(q);
        a0 = MA(a0, s, u);
        a1 = MA(a1, s, w);
        s = SP(q + 1);
        b0 = MA(b0, s, u);
        b1 = MA(b1, s, w);
        s = SP(q + 2);
        d0 = MA(d0, s, u);
        d1 = MA(d1, s, w);
        s = SP(q + 3);
        e0 = MA(e0, s, u);
        e1 = MA(e1, s, w);
      }
      float *r = y + o * F + f;
      ST(r, a0);
      ST(r + 4, a1);
      r += F;
      ST(r, b0);
      ST(r + 4, b1);
      r += F;
      ST(r, d0);
      ST(r + 4, d1);
      r += F;
      ST(r, e0);
      ST(r + 4, e1);
    }
  }
}
/** Any other convolution of one group with stride 1 whose kernel is as high as the input: every output is a sum
 * of N shifted rows. F is a multiple of 16. */
static void conv(const float *x, int C, int H, int F, const float *W, int O, int KW, int pad, const float *b,
                 float *y) {
  static float t[65536] __attribute__((aligned(16)));
  static const float *row[512];
  int S = F + 2 * pad, N = 0;
  if (pad) {
    for (int r = 0; r < C * H; r++) {
      float *d = t + r * S;
      for (int i = 0; i < pad; i++)
        d[i] = d[S - 1 - i] = 0;
      memcpy(d + pad, x + r * F, 4 * F);
    }
    x = t;
  }
  for (int r = 0; r < C * H; r++)
    for (int j = 0; j < KW; j++)
      row[N++] = x + r * S + j;
  for (int o = 0; o < O; o++)
    for (int f = 0; f < F; f += 16) {
      v4 a0 = F4(b ? b[o] : 0), a1 = a0, a2 = a0, a3 = a0;
      const float *w = W + o * N;
      for (int n = 0; n < N; n++) {
        v4 s = SP(w + n);
        const float *r = row[n] + f;
        a0 = MA(a0, s, LD(r));
        a1 = MA(a1, s, LD(r + 4));
        a2 = MA(a2, s, LD(r + 8));
        a3 = MA(a3, s, LD(r + 12));
      }
      float *q = y + o * F + f;
      ST(q, a0);
      ST(q + 4, a1);
      ST(q + 8, a2);
      ST(q + 12, a3);
    }
}
/** One filter per channel, 3 wide with a zero on both sides, or 1 wide. */
static void depthwise(const float *x, int C, int F, const float *W, int KW, int stride, const float *b,
                      float *y) {
  int G = KW == 1 ? F : (F - 1) / stride + 1;
  for (int c = 0; c < C; c++, x += F, y += G) {
    if (KW == 1) {
      float w = W[c], d = b ? b[c] : 0;
      for (int f = 0; f < F; f++)
        y[f] = x[f] * w + d;
      continue;
    }
    float w0 = W[3 * c], w1 = W[3 * c + 1], w2 = W[3 * c + 2], d = b ? b[c] : 0;
    int last = G - 1, i = last * stride;
    y[0] = w1 * x[0] + w2 * x[1] + d;
    if (stride == 1)
      for (int f = 1; f < last; f++)
        y[f] = w0 * x[f - 1] + w1 * x[f] + w2 * x[f + 1] + d;
    else
      for (int f = 1, i = stride; f < last; f++, i += stride)
        y[f] = w0 * x[i - 1] + w1 * x[i] + w2 * x[i + 1] + d;
    y[last] = w0 * x[i - 1] + w1 * x[i] + (i + 1 < F ? w2 * x[i + 1] : 0) + d;
  }
}
/** A GRU over T steps in both directions, as ONNX defines it with linear_before_reset. W and R are packed like in
 * gemm, one after the other per direction. */
static void gru2(const float *x, int T, int I, int H, const float *W, const float *R, const float *B, float *y) {
  static float tw[64 * 3 * 256] __attribute__((aligned(16))), rr[3 * 256] __attribute__((aligned(16))),
      h[256] __attribute__((aligned(16)));
  for (int d = 0; d < 2; d++) {
    gemm(x, T, I, 3 * H, W + d * 3 * H * I, B + d * 6 * H, tw);
    for (int i = 0; i < H; i++)
      h[i] = 0;
    for (int s = 0; s < T; s++) {
      int t = d ? T - 1 - s : s;
      const float *w = tw + t * 3 * H;
      gemm(h, 1, H, 3 * H, R + d * 3 * H * H, B + d * 6 * H + 3 * H, rr);
      for (int i = 0; i < H; i += 4) {
        v4 z = vsig(wasm_f32x4_add(LD(w + i), LD(rr + i))),
           r = vsig(wasm_f32x4_add(LD(w + H + i), LD(rr + H + i))),
           n = vtanh(MA(LD(w + 2 * H + i), r, LD(rr + 2 * H + i)));
        v4 v = MA(n, z, wasm_f32x4_sub(LD(h + i), n));
        ST(h + i, v);
        ST(y + (2 * t + d) * H + i, v);
      }
    }
  }
}
static void layernorm(const float *x, int R, int N, const float *s, const float *b, float eps, float *y) {
  for (int r = 0; r < R; r++, x += N, y += N) {
    v4 m = F4(0), q = F4(0);
    for (int i = 0; i < N; i += 4)
      m = wasm_f32x4_add(m, LD(x + i));
    float mean = (wasm_f32x4_extract_lane(m, 0) + wasm_f32x4_extract_lane(m, 1) + wasm_f32x4_extract_lane(m, 2) +
                  wasm_f32x4_extract_lane(m, 3)) /
                 N;
    m = F4(mean);
    for (int i = 0; i < N; i += 4) {
      v4 d = wasm_f32x4_sub(LD(x + i), m);
      q = MA(q, d, d);
    }
    v4 g = F4(1 / __builtin_sqrtf((wasm_f32x4_extract_lane(q, 0) + wasm_f32x4_extract_lane(q, 1) +
                                   wasm_f32x4_extract_lane(q, 2) + wasm_f32x4_extract_lane(q, 3)) /
                                      N +
                                  eps));
    for (int i = 0; i < N; i += 4)
      ST(y + i, MA(LD(b + i), wasm_f32x4_mul(wasm_f32x4_sub(LD(x + i), m), g), LD(s + i)));
  }
}
static void transpose(const float *x, int A, int B, float *y) {
  int a = 0;
  for (; a + 4 <= A; a += 4) {
    int b = 0;
    for (; b + 4 <= B; b += 4) {
      const float *p = x + a * B + b;
      v4 r0 = LD(p), r1 = LD(p + B), r2 = LD(p + 2 * B), r3 = LD(p + 3 * B);
      float *q = y + b * A + a;
      v4 t0 = wasm_i32x4_shuffle(r0, r1, 0, 4, 1, 5), t1 = wasm_i32x4_shuffle(r0, r1, 2, 6, 3, 7),
         t2 = wasm_i32x4_shuffle(r2, r3, 0, 4, 1, 5), t3 = wasm_i32x4_shuffle(r2, r3, 2, 6, 3, 7);
      ST(q, wasm_i64x2_shuffle(t0, t2, 0, 2));
      ST(q + A, wasm_i64x2_shuffle(t0, t2, 1, 3));
      ST(q + 2 * A, wasm_i64x2_shuffle(t1, t3, 0, 2));
      ST(q + 3 * A, wasm_i64x2_shuffle(t1, t3, 1, 3));
    }
    for (; b < B; b++)
      for (int i = 0; i < 4; i++)
        y[b * A + a + i] = x[(a + i) * B + b];
  }
  for (; a < A; a++)
    for (int b = 0; b < B; b++)
      y[b * A + a] = x[a * B + b];
}
static float log_(float x) { // natural logarithm, relative error about 1e-7
  union {
    float f;
    int i;
  } u = {x};
  int e = (u.i >> 23) - 127;
  u.i = (u.i & 0x7fffff) | 0x3f800000;
  float m = u.f;
  if (m > 1.41421356f) {
    m *= .5f;
    e++;
  }
  float t = (m - 1) / (m + 1), s = t * t;
  return 2 * t * (1 + s * (.33333333f + s * (.2f + s * (.14285714f + s * (.11111111f + s * .09090909f))))) +
         e * .69314718f;
}

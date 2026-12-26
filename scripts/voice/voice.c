// DPDFNet2 at 48 kHz, with one 10 ms block of mono samples as both input and output.
// Only the worker runs this module. No allocation or host calls on the audio path.
#include "model.c"
#include "tables.h"

#define EXPORT(name) __attribute__((export_name(#name)))
enum { hop = 480, n = 2 * hop };
static const unsigned char packed[] = {
#embed "weights.bin"
};
_Static_assert(sizeof(packed) * 2 == sizeof(w), "incorrect weight count");
_Static_assert(sizeof(spec) == 2 * (hop + 1) * sizeof(float), "incorrect spectrum size");
_Static_assert(sizeof(initial) <= sizeof(state), "incorrect state size");

typedef struct {
  float re, im;
} Complex;
static Complex frame[n], scratch[n];
static float input[hop], previous[hop], tail[hop];

EXPORT(reset) void reset(void) {
  __builtin_memset(previous, 0, sizeof(previous));
  __builtin_memset(tail, 0, sizeof(tail));
  __builtin_memset(state, 0, sizeof(state));
  memcpy(state, initial, sizeof(initial));
}

// Expand finite binary16 weights once, including the small subnormal values.
EXPORT(init) float *init(void) {
  for (int i = 0; i < sizeof(w) / sizeof(float); ++i) {
    unsigned bits = packed[2 * i] | packed[2 * i + 1] << 8;
    unsigned magnitude = bits & 0x7fff;
    union {
      unsigned bits;
      float value;
    } normal = {(magnitude << 13) + (112 << 23)};
    float value = magnitude < 1024 ? magnitude * 0x1p-24f : normal.value;
    w[i] = bits & 0x8000 ? -value : value;
  }
  reset();
  return input;
}

static inline Complex rotate(Complex x, int phase) {
  return (Complex){x.re * cosine[phase] - x.im * sine[phase], x.re * sine[phase] + x.im * cosine[phase]};
}

// Stockham FFT. The five stages factor 960 as 4 * 4 * 4 * 3 * 5 and alternate buffers.
static Complex *fft(void) {
  Complex *from = frame, *to = scratch;
  for (int stride = 1; stride < n;) {
    int radix = stride < 64 ? 4 : stride == 64 ? 3 : 5;
    int groups = n / (radix * stride);
    for (int k = 0; k < groups; ++k) {
      for (int q = 0; q < stride; ++q) {
        int start = q + stride * k;
        for (int j = 0; j < radix; ++j) {
          Complex sum = from[start];
          for (int u = 1; u < radix; ++u) {
            Complex value = rotate(from[start + u * stride * groups], (u * j % radix) * (n / radix));
            sum.re += value.re;
            sum.im += value.im;
          }
          to[q + stride * (radix * k + j)] = rotate(sum, j * k * stride);
        }
      }
    }
    Complex *swap = from;
    from = to;
    to = swap;
    stride *= radix;
  }
  return from;
}

EXPORT(process) void process(void) {
  for (int i = 0; i < hop; ++i) {
    frame[i] = (Complex){previous[i] * window[i], 0};
    frame[i + hop] = (Complex){input[i] * window[i + hop], 0};
    previous[i] = input[i];
  }
  Complex *bins = fft();
  memcpy(spec, bins, sizeof(spec));
  run_model();

  // The mirrored negative frequencies make a real signal. Conjugate first to use the forward FFT again.
  for (int i = 0; i <= hop; ++i) {
    frame[i] = (Complex){spec[2 * i], -spec[2 * i + 1]};
    if (i && i < hop)
      frame[n - i] = (Complex){spec[2 * i], spec[2 * i + 1]};
  }
  Complex *decoded = fft();
  for (int i = 0; i < hop; ++i) {
    input[i] = tail[i] + decoded[i].re * window[i] / n;
    tail[i] = decoded[i + hop].re * window[i + hop] / n;
  }
}

/* Speech to text with TinyASR, for LocalMaxxer's voice typing.
 *
 *   lmx-tinyasr <model.tzf> <silero_vad.onnx> <language> [threads]  < 16 kHz mono PCM16
 *
 * Prints {"lang":"uz-Latn","pieces":[[{"text":..,"start":..,"end":..}], ...]} on stdout.
 * On failure it prints the reason on stderr and exits with 1. */
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include "tinyasr.h"

#define BLOCK 16000

static int first = 1;

static void drain(tinyasr_file *f) {
    const char *piece;
    while ((piece = tinyasr_file_next(f)) != NULL) {
        if (!first) putchar(',');
        fputs(piece, stdout);
        first = 0;
    }
}

int main(int argc, char **argv) {
    if (argc < 4) {
        fprintf(stderr, "usage: lmx-tinyasr <model.tzf> <silero_vad.onnx> <language> [threads]\n");
        return 1;
    }
    char err[512] = "unknown error";
    tinyasr_models *m = tinyasr_load_file(argv[1], argv[2], err, sizeof err);
    if (m == NULL) {
        fprintf(stderr, "%s\n", err);
        return 1;
    }
    int threads = argc > 4 ? atoi(argv[4]) : 1;
    if (threads > 1) tinyasr_set_threads(m, (uint32_t)threads);
    tinyasr_file *f = tinyasr_file_new(m, argv[3], 0, err, sizeof err);
    if (f == NULL) {
        fprintf(stderr, "%s\n", err);
        tinyasr_free(m);
        return 1;
    }
    printf("{\"lang\":\"%s\",\"pieces\":[", tinyasr_file_lang(f));
    static int16_t in[BLOCK];
    static float pcm[BLOCK];
    size_t n;
    while ((n = fread(in, sizeof in[0], BLOCK, stdin)) > 0) {
        for (size_t i = 0; i < n; i++) pcm[i] = (float)in[i] / 32768.0f;
        tinyasr_file_push(f, pcm, n);
        drain(f);
    }
    tinyasr_file_finish(f);
    drain(f);
    puts("]}");
    tinyasr_file_free(f);
    tinyasr_free(m);
    return fflush(stdout) == 0 ? 0 : 1;
}

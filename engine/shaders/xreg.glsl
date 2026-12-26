float q4k_sub_r(U32 w, uint row, uint cols, uint j, float xr[32]) {
    uint sb = j >> 3;
    uint s = j & 7u;
    uint base = row * ((cols >> 8) * 36u) + sb * 36u;
    vec2 dm = unpackHalf2x16(w.v[base]);
    uint scv;
    uint mn;
    if (s < 4u) {
        scv = q4k_byte(w, base + 1u, s) & 63u;
        mn = q4k_byte(w, base + 1u, s + 4u) & 63u;
    } else {
        scv = (q4k_byte(w, base + 1u, s + 4u) & 0xFu) | ((q4k_byte(w, base + 1u, s - 4u) >> 6u) << 4u);
        mn = (q4k_byte(w, base + 1u, s + 4u) >> 4u) | ((q4k_byte(w, base + 1u, s) >> 6u) << 4u);
    }
    uint qb = base + 4u + 8u * (s >> 1);
    uint shift = 4u * (s & 1u);
    float sum = 0.0;
    float xs = 0.0;
    [[unroll]] for (uint k = 0u; k < 8u; k++) {
        uint q = w.v[qb + k] >> shift;
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            float xv = xr[4u * k + e];
            sum += float((q >> (8u * e)) & 0xFu) * xv;
            xs += xv;
        }
    }
    return dm.x * float(scv) * sum - dm.y * float(mn) * xs;
}

uint wwin(uint a, uint b, uint sh) {
    return sh == 0u ? a : (a >> sh) | (b << (32u - sh));
}

float q8_0_sub_r(U32 w, uint row, uint cols, uint j, float xr[32]) {
    uint bo = (row * (cols >> 5) + j) * 34u;
    float d = half_at(w, bo);
    uint st = bo + 2u;
    uint a = st >> 2;
    uint sh = (st & 3u) * 8u;
    uint dw[9];
    [[unroll]] for (uint k = 0u; k < 8u; k++) dw[k] = w.v[a + k];
    dw[8] = 0u;
    if (sh != 0u) dw[8] = w.v[a + 8u];
    float sum = 0.0;
    [[unroll]] for (uint k = 0u; k < 8u; k++) {
        uint q = wwin(dw[k], dw[k + 1u], sh);
        [[unroll]] for (uint e = 0u; e < 4u; e++) sum += s8(q, e) * xr[4u * k + e];
    }
    return d * sum;
}

float q4_0_sub_r(U32 w, uint row, uint cols, uint j, float xr[32]) {
    uint bo = (row * (cols >> 5) + j) * 18u;
    float d = half_at(w, bo);
    uint st = bo + 2u;
    uint a = st >> 2;
    uint sh = (st & 3u) * 8u;
    uint dw[5];
    [[unroll]] for (uint k = 0u; k < 4u; k++) dw[k] = w.v[a + k];
    dw[4] = 0u;
    if (sh != 0u) dw[4] = w.v[a + 4u];
    float sum = 0.0;
    float xs = 0.0;
    [[unroll]] for (uint k = 0u; k < 4u; k++) {
        uint q = wwin(dw[k], dw[k + 1u], sh);
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            float lo = xr[4u * k + e];
            float hi = xr[16u + 4u * k + e];
            sum += float((q >> (8u * e)) & 15u) * lo + float((q >> (8u * e + 4u)) & 15u) * hi;
            xs += lo + hi;
        }
    }
    return d * (sum - 8.0 * xs);
}

float fp4m(uint n) {
    uint m = n & 7u;
    float v = float(m < 4u ? m : ((2u | (m & 1u)) << ((m >> 1) - 1u)));
    return (n & 8u) != 0u ? -v : v;
}

float mxfp4_sub_r(U32 w, uint row, uint cols, uint j, float xr[32]) {
    uint bo = (row * (cols >> 5) + j) * 17u;
    float d = e8m0_half(rb(w, bo));
    uint st = bo + 1u;
    uint a = st >> 2;
    uint sh = (st & 3u) * 8u;
    uint dw[5];
    [[unroll]] for (uint k = 0u; k < 4u; k++) dw[k] = w.v[a + k];
    dw[4] = 0u;
    if (sh != 0u) dw[4] = w.v[a + 4u];
    float sum = 0.0;
    [[unroll]] for (uint k = 0u; k < 4u; k++) {
        uint q = wwin(dw[k], dw[k + 1u], sh);
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            sum += fp4m((q >> (8u * e)) & 15u) * xr[4u * k + e];
            sum += fp4m((q >> (8u * e + 4u)) & 15u) * xr[16u + 4u * k + e];
        }
    }
    return d * sum;
}

float q5k_sub_r(U32 w, uint row, uint cols, uint j, float xr[32]) {
    uint s = j & 7u;
    uint base = row * ((cols >> 8) * 44u) + (j >> 3) * 44u;
    vec2 dm = unpackHalf2x16(w.v[base]);
    uint a;
    uint m;
    if (s < 4u) {
        a = q4k_byte(w, base + 1u, s) & 63u;
        m = q4k_byte(w, base + 1u, s + 4u) & 63u;
    } else {
        a = (q4k_byte(w, base + 1u, s + 4u) & 0xFu) | ((q4k_byte(w, base + 1u, s - 4u) >> 6u) << 4u);
        m = (q4k_byte(w, base + 1u, s + 4u) >> 4u) | ((q4k_byte(w, base + 1u, s) >> 6u) << 4u);
    }
    uint qb = base + 12u + 8u * (s >> 1);
    uint sh = 4u * (s & 1u);
    float sum = 0.0;
    float xs = 0.0;
    [[unroll]] for (uint k = 0u; k < 8u; k++) {
        uint q = ((w.v[qb + k] >> sh) & 0x0F0F0F0Fu) | (((w.v[base + 4u + k] >> s) & 0x01010101u) << 4);
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            float xv = xr[4u * k + e];
            sum += float((q >> (8u * e)) & 0xFFu) * xv;
            xs += xv;
        }
    }
    return dm.x * float(a) * sum - dm.y * float(m) * xs;
}

float q6k_sub_r(U32 w, uint row, uint cols, uint j, float xr[32]) {
    uint s = j & 7u;
    uint hs = s >> 2;
    uint qd = s & 3u;
    uint blk = row * ((cols >> 8) * 210u) + (j >> 3) * 210u;
    uint sh = (blk & 3u) * 8u;
    uint la = (blk + 64u * hs + (qd & 1u) * 32u) >> 2;
    uint ha = (blk + 128u + 32u * hs) >> 2;
    uint ql[9];
    uint qh[9];
    [[unroll]] for (uint k = 0u; k < 8u; k++) {
        ql[k] = w.v[la + k];
        qh[k] = w.v[ha + k];
    }
    ql[8] = 0u;
    qh[8] = 0u;
    if (sh != 0u) {
        ql[8] = w.v[la + 8u];
        qh[8] = w.v[ha + 8u];
    }
    uint nsh = qd >= 2u ? 4u : 0u;
    uint hsh = 2u * qd;
    uint sw = rw4(w, blk + 192u + 8u * hs + 2u * qd);
    float sc0 = float(int(sw << 24) >> 24);
    float sc1 = float(int(sw << 16) >> 24);
    float d = half_at(w, blk + 208u);
    float s0 = 0.0;
    float x0 = 0.0;
    float s1 = 0.0;
    float x1 = 0.0;
    [[unroll]] for (uint k = 0u; k < 8u; k++) {
        uint q = ((wwin(ql[k], ql[k + 1u], sh) >> nsh) & 0x0F0F0F0Fu) | (((wwin(qh[k], qh[k + 1u], sh) >> hsh) & 0x03030303u) << 4);
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            float xv = xr[4u * k + e];
            float t = float((q >> (8u * e)) & 0xFFu) * xv;
            if (k < 4u) {
                s0 += t;
                x0 += xv;
            } else {
                s1 += t;
                x1 += xv;
            }
        }
    }
    return d * (sc0 * (s0 - 32.0 * x0) + sc1 * (s1 - 32.0 * x1));
}

float dot8s_r(uint lo, uint hi, uint s, float xr[32], uint xo) {
    float acc = 0.0;
    [[unroll]] for (uint e = 0u; e < 4u; e++) {
        float a = float((lo >> (8u * e)) & 0xFFu) * xr[xo + e];
        float b = float((hi >> (8u * e)) & 0xFFu) * xr[xo + 4u + e];
        acc += ((s >> e) & 1u) != 0u ? -a : a;
        acc += ((s >> (e + 4u)) & 1u) != 0u ? -b : b;
    }
    return acc;
}

float iq_dot32_r(uint kind, U32 w, U32 grid, uint blk, uint ib, float xr[32]) {
    float d = unpackHalf2x16(rh(w, blk)).x;
    float sum = 0.0;
#ifdef DS
    if (kind == 15u) {
        uint h = rh(w, blk + 34u + 2u * ib);
        uint q = rw(w, blk + 2u + 4u * ib);
        float xs = 0.0;
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint g = g1s(grid, ((q >> (8u * l)) & 255u) | (((h >> (3u * l)) & 7u) << 8));
            [[unroll]] for (uint e = 0u; e < 8u; e++) {
                float xv = xr[8u * l + e];
                sum += float((g >> (2u * e)) & 3u) * xv;
                xs += xv;
            }
        }
        return d * float(2u * ((h >> 12) & 7u) + 1u) * (sum + ((h & 0x8000u) != 0u ? -1.125 : -0.875) * xs);
    }
#endif
    if (kind == 4u) {
        uint q = blk + 2u + 8u * ib;
        uint idx = rw(w, q);
        uint ss = rw(w, q + 4u);
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint gi = 2u * ((idx >> (8u * l)) & 255u);
            sum += dot8s_r(grid.v[gi], grid.v[gi + 1u], ks((ss >> (7u * l)) & 127u), xr, 8u * l);
        }
        return sum * d * (0.5 + float(ss >> 28)) * 0.25;
    } else if (kind == 5u) {
        uint q01 = rw(w, blk + 2u + 8u * ib);
        uint q23 = rw(w, blk + 6u + 8u * ib);
        uint sc = rb(w, blk + 66u + ib);
        float s0 = 0.0;
        float s1 = 0.0;
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint qv = ((l < 2u ? q01 : q23) >> (16u * (l & 1u))) & 0xFFFFu;
            uint gi = G2XS + 2u * (qv & 511u);
            float r = dot8s_r(grid.v[gi], grid.v[gi + 1u], ks(qv >> 9), xr, 8u * l);
            if (l < 2u) s0 += r; else s1 += r;
        }
        return d * 0.25 * ((0.5 + float(sc & 15u)) * s0 + (0.5 + float(sc >> 4)) * s1);
    } else if (kind == 6u) {
        uint qs4 = rw(w, blk + 2u + 4u * ib);
        uint sg4 = rw(w, blk + 34u + 4u * ib);
        uint h = rb(w, blk + 66u + ib);
        uint sc = rb(w, blk + 74u + ib);
        float s0 = 0.0;
        float s1 = 0.0;
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint gi = G2S + 2u * (((qs4 >> (8u * l)) & 255u) | ((h << (8u - 2u * l)) & 0x300u));
            float r = dot8s_r(grid.v[gi], grid.v[gi + 1u], (sg4 >> (8u * l)) & 255u, xr, 8u * l);
            if (l < 2u) s0 += r; else s1 += r;
        }
        return d * 0.25 * ((0.5 + float(sc & 15u)) * s0 + (0.5 + float(sc >> 4)) * s1);
    } else if (kind == 7u) {
        uint qa = rw(w, blk + 2u + 8u * ib);
        uint qb = rw(w, blk + 6u + 8u * ib);
        uint aux = rw(w, blk + 66u + 4u * ib);
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint qq = l < 2u ? qa : qb;
            uint sh = 16u * (l & 1u);
            uint lo = grid.v[G3XXS + ((qq >> sh) & 255u)];
            uint hi = grid.v[G3XXS + ((qq >> (sh + 8u)) & 255u)];
            sum += dot8s_r(lo, hi, ks((aux >> (7u * l)) & 127u), xr, 8u * l);
        }
        return sum * d * (0.5 + float(aux >> 28)) * 0.5;
    } else if (kind == 8u) {
        uint qa = rw(w, blk + 2u + 8u * ib);
        uint qb = rw(w, blk + 6u + 8u * ib);
        uint h = rb(w, blk + 66u + ib);
        uint sg4 = rw(w, blk + 74u + 4u * ib);
        uint sc = rb(w, blk + 106u + ib / 2u);
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint qq = l < 2u ? qa : qb;
            uint sh = 16u * (l & 1u);
            uint lo = grid.v[G3S + (((qq >> sh) & 255u) | ((h << (8u - 2u * l)) & 256u))];
            uint hi = grid.v[G3S + (((qq >> (sh + 8u)) & 255u) | ((h << (7u - 2u * l)) & 256u))];
            sum += dot8s_r(lo, hi, (sg4 >> (8u * l)) & 255u, xr, 8u * l);
        }
        return sum * d * float(1u + 2u * ((ib & 1u) == 0u ? (sc & 15u) : (sc >> 4)));
    }
    uint shv = rh(w, blk + 2u);
    uint sl = rb(w, blk + 4u + ib / 2u);
    uint ls = ((sl >> (4u * (ib & 1u))) & 15u) | (((shv >> (2u * ib)) & 3u) << 4);
    [[unroll]] for (uint k = 0u; k < 4u; k++) {
        uint q = rw(w, blk + 8u + 16u * ib + 4u * k);
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            uint n0 = (q >> (8u * e)) & 15u;
            uint n1 = (q >> (8u * e + 4u)) & 15u;
            sum += s8(grid.v[GKV + (n0 >> 2)], n0 & 3u) * xr[4u * k + e];
            sum += s8(grid.v[GKV + (n1 >> 2)], n1 & 3u) * xr[16u + 4u * k + e];
        }
    }
    return sum * d * float(int(ls) - 32);
}

float xsub_r(uint kind, U32 w, U32 grid, uint row, uint cols, uint j, float xr[32]) {
    if (kind == 3u) return q4k_sub_r(w, row, cols, j, xr);
    if (kind == 10u) return q6k_sub_r(w, row, cols, j, xr);
    if (kind == 11u) return q5k_sub_r(w, row, cols, j, xr);
    if (kind == 12u) return q8_0_sub_r(w, row, cols, j, xr);
    if (kind == 13u) return mxfp4_sub_r(w, row, cols, j, xr);
    if (kind == 14u) return q4_0_sub_r(w, row, cols, j, xr);
    uint bsz = iq_bsz(kind);
    uint blk = row * ((cols >> 8) * bsz) + (j >> 3) * bsz;
    return iq_dot32_r(kind, w, grid, blk, j & 7u, xr);
}

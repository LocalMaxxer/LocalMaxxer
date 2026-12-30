layout(buffer_reference, std430, buffer_reference_align = 4) readonly buffer U32 { uint v[]; };
layout(buffer_reference, std430, buffer_reference_align = 16) readonly buffer WQ4 { uvec4 v[]; };
layout(buffer_reference, std430, buffer_reference_align = 4) buffer F32 { float v[]; };

uint q4hb(uvec4 h, uint b) {
    uint w = b < 4u ? h.y : (b < 8u ? h.z : h.w);
    return (w >> (8u * (b & 3u))) & 0xFFu;
}

float s8(uint w, uint e) {
    return float(int(w << (24u - 8u * e)) >> 24);
}

// Q4_K and Q5_K block header: word 0 holds d and dmin as halves, words 1..3 hold
// the 12 packed scale and min bytes. h is a uvec4 copy of those four words.
uvec4 q4k_head(U32 w, uint base) {
    return uvec4(w.v[base], w.v[base + 1u], w.v[base + 2u], w.v[base + 3u]);
}

// Scale and min of sub-block s (0..7) as d * scale and dmin * min.
void q4k_dm(uvec4 h, uint s, out float d, out float m) {
    vec2 dm = unpackHalf2x16(h.x);
    uint scv;
    uint mn;
    if (s < 4u) {
        scv = q4hb(h, s) & 63u;
        mn = q4hb(h, s + 4u) & 63u;
    } else {
        scv = (q4hb(h, s + 4u) & 0xFu) | ((q4hb(h, s - 4u) >> 6u) << 4u);
        mn = (q4hb(h, s + 4u) >> 4u) | ((q4hb(h, s) >> 6u) << 4u);
    }
    d = dm.x * float(scv);
    m = dm.y * float(mn);
}

// Four 4-bit Q4_K values from one word, already shifted for the sub-block half.
vec4 q4k_4(uint q, float d, float m) {
    return vec4(
        d * float(q & 0xFu) - m,
        d * float((q >> 8u) & 0xFu) - m,
        d * float((q >> 16u) & 0xFu) - m,
        d * float((q >> 24u) & 0xFu) - m);
}

// Dot product of one Q4_K sub-block (8 words from qb, already shifted) with 32 values.
float q4k_dot8(U32 w, uint qb, uint shift, float d, float m, float xr[32]) {
    float sum = 0.0;
    float xs = 0.0;
    for (uint k = 0u; k < 8u; k++) {
        uint q = w.v[qb + k] >> shift;
        for (uint e = 0u; e < 4u; e++) {
            float xv = xr[4u * k + e];
            sum += float((q >> (8u * e)) & 0xFu) * xv;
            xs += xv;
        }
    }
    return d * sum - m * xs;
}

// 16 Q4_K values from the 4 words at qb (qb must be a multiple of 4 words).
void q4k_16(WQ4 w4, uint qb, uint shift, float d, float m, out float v[16]) {
    uvec4 qv = w4.v[qb >> 2];
    for (uint k = 0u; k < 4u; k++) {
        vec4 f = q4k_4(qv[k] >> shift, d, m);
        v[4u * k] = f.x; v[4u * k + 1u] = f.y; v[4u * k + 2u] = f.z; v[4u * k + 3u] = f.w;
    }
}

float q4k_sub(U32 w, uint row, uint cols, uint j, F32 x, uint xoff) {
    uint s = j & 7u;
    uint base = row * ((cols >> 8) * 36u) + (j >> 3) * 36u;
    float d;
    float m;
    q4k_dm(q4k_head(w, base), s, d, m);
    float xr[32];
    uint xb = xoff + j * 32u;
    for (uint e = 0u; e < 32u; e++) xr[e] = x.v[xb + e];
    return q4k_dot8(w, base + 4u + 8u * (s >> 1), 4u * (s & 1u), d, m, xr);
}

void dec8_q4k(U32 w, uint cols, uint row, uint k0, uint part, out float v[8]);

void dec8(U32 w, F32 sc, uint kind, uint cols, uint row, uint k0, uint part, out float v[8]) {
#ifdef DS
    if (kind == 16u) {
        uint nb = cols >> 5;
        uint b = k0 >> 5;
        uint lane = row & 63u;
        uint a = w.v[(((row >> 6) * nb + b) * 64u + lane) * 4u + part];
        U32 su = U32(sc);
        uint so = (row >> 6) * (64u + nb * 32u);
        uint m = su.v[so + 64u + b * 32u + (lane >> 1)] >> (16u * (lane & 1u));
        float s = uintBitsToFloat(su.v[so + lane]) * exp2(float(m & 0xFFu) * -0.0625);
        float z = float((m >> 8) & 0xFFu) * 0.0625;
        for (uint e = 0u; e < 4u; e++) {
            v[e] = s * (float((a >> (8u * e)) & 15u) - z);
            v[e + 4u] = s * (float((a >> (8u * e + 4u)) & 15u) - z);
        }
    } else if (kind == 0u) {
#else
    if (kind == 0u) {
#endif
        uint base = row * (cols >> 2) + (k0 >> 2) + part * 2u;
        float d = sc.v[row * (cols >> 5) + (k0 >> 5)];
        uint a = w.v[base];
        uint b = w.v[base + 1u];
        for (uint e = 0u; e < 4u; e++) {
            v[e] = s8(a, e) * d;
            v[e + 4u] = s8(b, e) * d;
        }
    } else if (kind == 1u) {
        uint base = row * (cols >> 1) + (k0 >> 1) + part * 4u;
        for (uint e = 0u; e < 4u; e++) {
            uint x = w.v[base + e];
            v[2u * e] = uintBitsToFloat(x << 16);
            v[2u * e + 1u] = uintBitsToFloat(x & 0xFFFF0000u);
        }
    } else if (kind == 2u) {
        uint base = row * cols + k0 + part * 8u;
        for (uint e = 0u; e < 8u; e++) v[e] = uintBitsToFloat(w.v[base + e]);
    } else if (kind == 4u) {
        uint bo = (row * (cols >> 5) + (k0 >> 5)) * 18u;
        uint dw = w.v[bo >> 2];
        float d = unpackHalf2x16((bo & 2u) != 0u ? (dw >> 16) : (dw & 0xFFFFu)).x;
        uint qo = bo + 2u + (part & 1u) * 8u;
        uint sh = (part >> 1) * 4u;
        for (uint e = 0u; e < 8u; e++) {
            uint o = qo + e;
            uint by = (w.v[o >> 2] >> (8u * (o & 3u))) & 0xFFu;
            v[e] = (float((by >> sh) & 15u) - 8.0) * d;
        }
    } else {
        dec8_q4k(w, cols, row, k0, part, v);
    }
}

void dec8_q4k(U32 w, uint cols, uint row, uint k0, uint part, out float v[8]) {
    uint j = k0 >> 5;
    uint s = j & 7u;
    uint base = row * ((cols >> 8) * 36u) + (j >> 3) * 36u;
    float d;
    float m;
    q4k_dm(q4k_head(w, base), s, d, m);
    uint qb = base + 4u + 8u * (s >> 1) + part * 2u;
    uint shift = 4u * (s & 1u);
    vec4 a = q4k_4(w.v[qb] >> shift, d, m);
    vec4 b = q4k_4(w.v[qb + 1u] >> shift, d, m);
    v[0] = a.x; v[1] = a.y; v[2] = a.z; v[3] = a.w;
    v[4] = b.x; v[5] = b.y; v[6] = b.z; v[7] = b.w;
}

const uint G2XS = 512u;
const uint G2S = 1536u;
const uint G3XXS = 3584u;
const uint G3S = 3840u;
const uint GKV = 4352u;
#ifdef DS
const uint G1S = 4356u;
#endif

uint rb(U32 w, uint o) {
    return (w.v[o >> 2] >> (8u * (o & 3u))) & 0xFFu;
}

uint rh(U32 w, uint o) {
    return (w.v[o >> 2] >> (8u * (o & 3u))) & 0xFFFFu;
}

uint rw(U32 w, uint o) {
    uint a = w.v[o >> 2];
    if ((o & 3u) == 0u) return a;
    return (a >> 16) | (w.v[(o >> 2) + 1u] << 16);
}

uint rb2(U32 w, uint o) {
    return rb(w, o) | (rb(w, o + 1u) << 8);
}

float hf(U32 w, uint o) {
    return unpackHalf2x16(rb2(w, o)).x;
}

uint rw4(U32 w, uint bo) {
    uint wi = bo >> 2;
    uint sh = (bo & 3u) * 8u;
    uint a = w.v[wi];
    return sh == 0u ? a : (a >> sh) | (w.v[wi + 1u] << (32u - sh));
}

float half_at(U32 w, uint bo) {
    uint a = w.v[bo >> 2];
    return unpackHalf2x16((bo & 2u) != 0u ? (a >> 16) : (a & 0xFFFFu)).x;
}

void kq8(uint kind, U32 w, uint row, uint cols, uint j, uint part, out float sc, out float mn, out uint q0, out uint q1, out uint hb0, out uint hb1) {
    if (kind == 12u) {
        uint bo = (row * (cols >> 5) + j) * 34u;
        sc = half_at(w, bo);
        mn = 0.0;
        q0 = rw4(w, bo + 2u + part * 8u);
        q1 = rw4(w, bo + 6u + part * 8u);
        hb0 = 0u;
        hb1 = 0u;
        return;
    }
    uint s = j & 7u;
    if (kind == 11u) {
        uint base = row * ((cols >> 8) * 44u) + (j >> 3) * 44u;
        q4k_dm(q4k_head(w, base), s, sc, mn);
        uint qb = base + 12u + 8u * (s >> 1) + part * 2u;
        uint sh = 4u * (s & 1u);
        q0 = (w.v[qb] >> sh) & 0x0F0F0F0Fu;
        q1 = (w.v[qb + 1u] >> sh) & 0x0F0F0F0Fu;
        hb0 = ((w.v[base + 4u + part * 2u] >> s) & 0x01010101u) << 4;
        hb1 = ((w.v[base + 5u + part * 2u] >> s) & 0x01010101u) << 4;
        q0 |= hb0;
        q1 |= hb1;
        return;
    }
    uint blk = row * ((cols >> 8) * 210u) + (j >> 3) * 210u;
    uint hs = s >> 2;
    uint qd = s & 3u;
    uint l0 = part * 8u;
    uint qlo = blk + 64u * hs + (qd & 1u) * 32u + l0;
    uint qho = blk + 128u + 32u * hs + l0;
    uint nsh = qd >= 2u ? 4u : 0u;
    uint hsh = 2u * qd;
    q0 = ((rw4(w, qlo) >> nsh) & 0x0F0F0F0Fu) | (((rw4(w, qho) >> hsh) & 0x03030303u) << 4);
    q1 = ((rw4(w, qlo + 4u) >> nsh) & 0x0F0F0F0Fu) | (((rw4(w, qho + 4u) >> hsh) & 0x03030303u) << 4);
    uint sw = rw4(w, blk + 192u + 8u * hs + 2u * qd);
    float scv = float(int(((part < 2u) ? sw : (sw >> 8)) << 24) >> 24);
    sc = half_at(w, blk + 208u) * scv;
    mn = 32.0 * sc;
    hb0 = 0u;
    hb1 = 0u;
}

float kq_unpack(uint kind, uint q, uint e) {
    uint b = (q >> (8u * e)) & 0xFFu;
    return kind == 12u ? float(int(b << 24) >> 24) : float(b);
}

float oai_act(float g, float u) {
    g = min(g, 7.0);
    u = clamp(u, -7.0, 7.0);
    return g / (1.0 + exp(-1.702 * g)) * (u + 1.0);
}

float gelu_t(float g) {
    return 0.5 * g * (1.0 + tanh(0.7978846 * (g + 0.044715 * g * g * g)));
}

float e8m0_half(uint e) {
    return e < 2u ? uintBitsToFloat(0x00200000u << e) : uintBitsToFloat((e - 1u) << 23);
}

uint kq_blk(uint kind, uint row, uint cols, uint j) {
    if (kind == 12u) return row * ((cols >> 5) * 34u) + j * 34u;
    if (kind == 13u) return row * ((cols >> 5) * 17u) + j * 17u;
    if (kind == 14u) return row * ((cols >> 5) * 18u) + j * 18u;
    uint bsz = kind == 10u ? 210u : 176u;
    return row * ((cols >> 8) * bsz) + (j >> 3) * bsz;
}

float kq_val(uint kind, U32 w, uint blk, uint j8, uint l) {
    if (kind == 12u) {
        return hf(w, blk) * float(int(rb(w, blk + 2u + l) << 24) >> 24);
    }
    if (kind == 14u) {
        uint qb = rb(w, blk + 2u + (l & 15u));
        uint nib = l < 16u ? (qb & 15u) : (qb >> 4);
        return hf(w, blk) * (float(nib) - 8.0);
    }
    if (kind == 13u) {
        uint qb = rb(w, blk + 1u + (l & 15u));
        uint nib = l < 16u ? (qb & 15u) : (qb >> 4);
        float mag = float(nib & 7u);
        mag = (nib & 7u) == 5u ? 6.0 : (nib & 7u) == 6u ? 8.0 : (nib & 7u) == 7u ? 12.0 : mag;
        return e8m0_half(rb(w, blk)) * ((nib & 8u) != 0u ? -mag : mag);
    }
    if (kind == 10u) {
        uint hs = j8 >> 2;
        uint qd = j8 & 3u;
        uint qlb = rb(w, blk + 64u * hs + (qd & 1u) * 32u + l);
        uint nib = qd >= 2u ? (qlb >> 4) : (qlb & 15u);
        uint qh = (rb(w, blk + 128u + 32u * hs + l) >> (2u * qd)) & 3u;
        int q = int(nib | (qh << 4)) - 32;
        int sc = int(rb(w, blk + 192u + 8u * hs + l / 16u + 2u * qd) << 24) >> 24;
        return hf(w, blk + 208u) * float(sc) * float(q);
    }
    float d = hf(w, blk);
    float dmin = hf(w, blk + 2u);
    uint scv;
    uint mn;
    if (j8 < 4u) {
        scv = rb(w, blk + 4u + j8) & 63u;
        mn = rb(w, blk + 8u + j8) & 63u;
    } else {
        scv = (rb(w, blk + 8u + j8) & 15u) | ((rb(w, blk + j8) >> 6u) << 4u);
        mn = (rb(w, blk + 8u + j8) >> 4u) | ((rb(w, blk + 4u + j8) >> 6u) << 4u);
    }
    uint qb = rb(w, blk + 48u + 32u * (j8 >> 1) + l);
    uint nib = (j8 & 1u) != 0u ? (qb >> 4) : (qb & 15u);
    uint hb = (rb(w, blk + 16u + l) >> j8) & 1u;
    return d * float(scv) * float(nib + 16u * hb) - dmin * float(mn);
}

uint ks(uint v) {
    return v | ((uint(bitCount(v)) & 1u) << 7);
}

uint iq_bsz(uint kind) {
#ifdef DS
    return kind == 15u ? 50u : kind == 4u ? 66u : kind == 5u ? 74u : kind == 6u ? 82u : kind == 7u ? 98u : kind == 8u ? 110u : 136u;
}

uint g1s(U32 grid, uint i) {
    return (grid.v[G1S + (i >> 1)] >> (16u * (i & 1u))) & 0xFFFFu;
#else
    return kind == 4u ? 66u : kind == 5u ? 74u : kind == 6u ? 82u : kind == 7u ? 98u : kind == 8u ? 110u : 136u;
#endif
}

void iq8(uint kind, U32 w, U32 grid, uint blk, uint ib, uint l, out float v[8]) {
    float d = unpackHalf2x16(rh(w, blk)).x;
#ifdef DS
    if (kind == 15u) {
        uint h = rh(w, blk + 34u + 2u * ib);
        uint g = g1s(grid, rb(w, blk + 2u + 4u * ib + l) | (((h >> (3u * l)) & 7u) << 8));
        float dl = d * float(2u * ((h >> 12) & 7u) + 1u);
        float sh = (h & 0x8000u) != 0u ? -1.125 : -0.875;
        for (uint e = 0u; e < 8u; e++) v[e] = dl * (float((g >> (2u * e)) & 3u) + sh);
        return;
    }
#endif
    uint lo;
    uint hi;
    uint s;
    float db;
    if (kind == 4u) {
        uint q = blk + 2u + 8u * ib;
        uint ss = rw(w, q + 4u);
        uint gi = 2u * rb(w, q + l);
        lo = grid.v[gi];
        hi = grid.v[gi + 1u];
        s = ks((ss >> (7u * l)) & 127u);
        db = d * (0.5 + float(ss >> 28)) * 0.25;
    } else if (kind == 5u) {
        uint q = rh(w, blk + 2u + 2u * (4u * ib + l));
        uint gi = G2XS + 2u * (q & 511u);
        lo = grid.v[gi];
        hi = grid.v[gi + 1u];
        s = ks(q >> 9);
        uint sc = rb(w, blk + 66u + ib);
        db = d * (0.5 + float(l < 2u ? (sc & 15u) : (sc >> 4))) * 0.25;
    } else if (kind == 6u) {
        uint h = rb(w, blk + 66u + ib);
        uint gi = G2S + 2u * (rb(w, blk + 2u + 4u * ib + l) | ((h << (8u - 2u * l)) & 0x300u));
        lo = grid.v[gi];
        hi = grid.v[gi + 1u];
        s = rb(w, blk + 34u + 4u * ib + l);
        uint sc = rb(w, blk + 74u + ib);
        db = d * (0.5 + float(l < 2u ? (sc & 15u) : (sc >> 4))) * 0.25;
    } else if (kind == 7u) {
        uint aux = rw(w, blk + 66u + 4u * ib);
        lo = grid.v[G3XXS + rb(w, blk + 2u + 8u * ib + 2u * l)];
        hi = grid.v[G3XXS + rb(w, blk + 3u + 8u * ib + 2u * l)];
        s = ks((aux >> (7u * l)) & 127u);
        db = d * (0.5 + float(aux >> 28)) * 0.5;
    } else if (kind == 8u) {
        uint h = rb(w, blk + 66u + ib);
        lo = grid.v[G3S + (rb(w, blk + 2u + 8u * ib + 2u * l) | ((h << (8u - 2u * l)) & 256u))];
        hi = grid.v[G3S + (rb(w, blk + 3u + 8u * ib + 2u * l) | ((h << (7u - 2u * l)) & 256u))];
        s = rb(w, blk + 74u + 4u * ib + l);
        uint sc = rb(w, blk + 106u + ib / 2u);
        db = d * float(1u + 2u * ((ib & 1u) == 0u ? (sc & 15u) : (sc >> 4)));
    } else {
        uint sh = rh(w, blk + 2u);
        uint sl = rb(w, blk + 4u + ib / 2u);
        uint ls = ((sl >> (4u * (ib & 1u))) & 15u) | (((sh >> (2u * ib)) & 3u) << 4);
        db = d * float(int(ls) - 32);
        uint qb = blk + 8u + 16u * ib + 8u * (l & 1u);
        uint shift = l < 2u ? 0u : 4u;
        uint a = rw(w, qb);
        uint b = rw(w, qb + 4u);
        for (uint e = 0u; e < 4u; e++) {
            uint n0 = (a >> (8u * e + shift)) & 15u;
            uint n1 = (b >> (8u * e + shift)) & 15u;
            v[e] = db * s8(grid.v[GKV + (n0 >> 2)], n0 & 3u);
            v[e + 4u] = db * s8(grid.v[GKV + (n1 >> 2)], n1 & 3u);
        }
        return;
    }
    for (uint e = 0u; e < 4u; e++) {
        float g0 = db * float((lo >> (8u * e)) & 0xFFu);
        float g1 = db * float((hi >> (8u * e)) & 0xFFu);
        v[e] = (s & (1u << e)) != 0u ? -g0 : g0;
        v[e + 4u] = (s & (16u << e)) != 0u ? -g1 : g1;
    }
}

void dec8x(U32 w, U32 grid, uint kind, uint cols, uint row, uint k0, uint part, out float v[8]) {
    if (kind == 3u) {
        dec8_q4k(w, cols, row, k0, part, v);
        return;
    }
    if (kind >= 10u && kind <= 12u) {
        float sc;
        float mn;
        uint q0;
        uint q1;
        uint h0;
        uint h1;
        kq8(kind, w, row, cols, k0 >> 5, part, sc, mn, q0, q1, h0, h1);
        for (uint e = 0u; e < 4u; e++) {
            v[e] = sc * kq_unpack(kind, q0, e) - mn;
            v[e + 4u] = sc * kq_unpack(kind, q1, e) - mn;
        }
        return;
    }
#ifdef DS
    if (kind >= 10u && kind != 15u) {
#else
    if (kind >= 10u) {
#endif
        uint jj = k0 >> 5;
        uint kb = kq_blk(kind, row, cols, jj);
        for (uint e = 0u; e < 8u; e++) v[e] = kq_val(kind, w, kb, jj & 7u, part * 8u + e);
        return;
    }
    uint bsz = iq_bsz(kind);
    uint j = k0 >> 5;
    uint blk = row * ((cols >> 8) * bsz) + (j >> 3) * bsz;
    iq8(kind, w, grid, blk, j & 7u, part, v);
}

void dec16x(U32 w, U32 grid, uint kind, uint cols, uint row, uint j, uint hf, out float v[16]) {
    if (kind == 3u) {
        uint s = j & 7u;
        uint base = row * ((cols >> 8) * 36u) + (j >> 3) * 36u;
        WQ4 w4 = WQ4(w);
        float d;
        float m;
        q4k_dm(w4.v[base >> 2], s, d, m);
        q4k_16(w4, base + 4u + 8u * (s >> 1) + hf * 4u, 4u * (s & 1u), d, m, v);
    } else {
        float t0[8];
        dec8x(w, grid, kind, cols, row, j * 32u, hf * 2u, t0);
        for (uint e = 0u; e < 8u; e++) v[e] = t0[e];
        dec8x(w, grid, kind, cols, row, j * 32u, hf * 2u + 1u, t0);
        for (uint e = 0u; e < 8u; e++) v[8u + e] = t0[e];
    }
}

void dec32x(U32 w, U32 grid, uint kind, uint cols, uint row, uint j, out float v[32]) {
    if (kind == 3u) {
        uint s = j & 7u;
        uint base = row * ((cols >> 8) * 36u) + (j >> 3) * 36u;
        WQ4 w4 = WQ4(w);
        float d;
        float m;
        q4k_dm(w4.v[base >> 2], s, d, m);
        uint qb = base + 4u + 8u * (s >> 1);
        uint shift = 4u * (s & 1u);
        float t[16];
        q4k_16(w4, qb, shift, d, m, t);
        for (uint e = 0u; e < 16u; e++) v[e] = t[e];
        q4k_16(w4, qb + 4u, shift, d, m, t);
        for (uint e = 0u; e < 16u; e++) v[16u + e] = t[e];
    } else {
        for (uint part = 0u; part < 4u; part++) {
            float t[8];
            dec8x(w, grid, kind, cols, row, j * 32u, part, t);
            for (uint e = 0u; e < 8u; e++) v[part * 8u + e] = t[e];
        }
    }
}

float dot8s(uint lo, uint hi, uint s, F32 x, uint xo) {
    float acc = 0.0;
    for (uint e = 0u; e < 4u; e++) {
        float a = float((lo >> (8u * e)) & 0xFFu) * x.v[xo + e];
        float b = float((hi >> (8u * e)) & 0xFFu) * x.v[xo + 4u + e];
        acc += ((s >> e) & 1u) != 0u ? -a : a;
        acc += ((s >> (e + 4u)) & 1u) != 0u ? -b : b;
    }
    return acc;
}

float iq_dot32(uint kind, U32 w, U32 grid, uint blk, uint ib, F32 x, uint xb) {
    float d = unpackHalf2x16(rh(w, blk)).x;
    float sum = 0.0;
    if (kind == 4u) {
        uint q = blk + 2u + 8u * ib;
        uint idx = rw(w, q);
        uint ss = rw(w, q + 4u);
        for (uint l = 0u; l < 4u; l++) {
            uint gi = 2u * ((idx >> (8u * l)) & 255u);
            sum += dot8s(grid.v[gi], grid.v[gi + 1u], ks((ss >> (7u * l)) & 127u), x, xb + 8u * l);
        }
        return sum * d * (0.5 + float(ss >> 28)) * 0.25;
    } else if (kind == 5u) {
        uint q01 = rw(w, blk + 2u + 8u * ib);
        uint q23 = rw(w, blk + 6u + 8u * ib);
        uint sc = rb(w, blk + 66u + ib);
        float s0 = 0.0;
        float s1 = 0.0;
        for (uint l = 0u; l < 4u; l++) {
            uint qv = ((l < 2u ? q01 : q23) >> (16u * (l & 1u))) & 0xFFFFu;
            uint gi = G2XS + 2u * (qv & 511u);
            float r = dot8s(grid.v[gi], grid.v[gi + 1u], ks(qv >> 9), x, xb + 8u * l);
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
        for (uint l = 0u; l < 4u; l++) {
            uint gi = G2S + 2u * (((qs4 >> (8u * l)) & 255u) | ((h << (8u - 2u * l)) & 0x300u));
            float r = dot8s(grid.v[gi], grid.v[gi + 1u], (sg4 >> (8u * l)) & 255u, x, xb + 8u * l);
            if (l < 2u) s0 += r; else s1 += r;
        }
        return d * 0.25 * ((0.5 + float(sc & 15u)) * s0 + (0.5 + float(sc >> 4)) * s1);
    } else if (kind == 7u) {
        uint qa = rw(w, blk + 2u + 8u * ib);
        uint qb = rw(w, blk + 6u + 8u * ib);
        uint aux = rw(w, blk + 66u + 4u * ib);
        for (uint l = 0u; l < 4u; l++) {
            uint qq = l < 2u ? qa : qb;
            uint sh = 16u * (l & 1u);
            uint lo = grid.v[G3XXS + ((qq >> sh) & 255u)];
            uint hi = grid.v[G3XXS + ((qq >> (sh + 8u)) & 255u)];
            sum += dot8s(lo, hi, ks((aux >> (7u * l)) & 127u), x, xb + 8u * l);
        }
        return sum * d * (0.5 + float(aux >> 28)) * 0.5;
    } else if (kind == 8u) {
        uint qa = rw(w, blk + 2u + 8u * ib);
        uint qb = rw(w, blk + 6u + 8u * ib);
        uint h = rb(w, blk + 66u + ib);
        uint sg4 = rw(w, blk + 74u + 4u * ib);
        uint sc = rb(w, blk + 106u + ib / 2u);
        for (uint l = 0u; l < 4u; l++) {
            uint qq = l < 2u ? qa : qb;
            uint sh = 16u * (l & 1u);
            uint lo = grid.v[G3S + (((qq >> sh) & 255u) | ((h << (8u - 2u * l)) & 256u))];
            uint hi = grid.v[G3S + (((qq >> (sh + 8u)) & 255u) | ((h << (7u - 2u * l)) & 256u))];
            sum += dot8s(lo, hi, (sg4 >> (8u * l)) & 255u, x, xb + 8u * l);
        }
        return sum * d * float(1u + 2u * ((ib & 1u) == 0u ? (sc & 15u) : (sc >> 4)));
    }
    uint shv = rh(w, blk + 2u);
    uint sl = rb(w, blk + 4u + ib / 2u);
    uint ls = ((sl >> (4u * (ib & 1u))) & 15u) | (((shv >> (2u * ib)) & 3u) << 4);
    for (uint k = 0u; k < 4u; k++) {
        uint q = rw(w, blk + 8u + 16u * ib + 4u * k);
        for (uint e = 0u; e < 4u; e++) {
            uint n0 = (q >> (8u * e)) & 15u;
            uint n1 = (q >> (8u * e + 4u)) & 15u;
            sum += s8(grid.v[GKV + (n0 >> 2)], n0 & 3u) * x.v[xb + 4u * k + e];
            sum += s8(grid.v[GKV + (n1 >> 2)], n1 & 3u) * x.v[xb + 16u + 4u * k + e];
        }
    }
    return sum * d * float(int(ls) - 32);
}

float xsub(uint kind, U32 w, U32 grid, uint row, uint cols, uint j, F32 x, uint xoff) {
    if (kind == 3u) return q4k_sub(w, row, cols, j, x, xoff);
    if (kind >= 10u && kind <= 12u) {
        float tot = 0.0;
        for (uint part = 0u; part < 4u; part++) {
            float sc;
            float mn;
            uint q0;
            uint q1;
            uint h0;
            uint h1;
            kq8(kind, w, row, cols, j, part, sc, mn, q0, q1, h0, h1);
            uint xb = xoff + j * 32u + part * 8u;
            float sq = 0.0;
            float sx = 0.0;
            for (uint e = 0u; e < 4u; e++) {
                float a = x.v[xb + e];
                float b = x.v[xb + 4u + e];
                sq += kq_unpack(kind, q0, e) * a + kq_unpack(kind, q1, e) * b;
                sx += a + b;
            }
            tot += sc * sq - mn * sx;
        }
        return tot;
    }
#ifdef DS
    if (kind == 15u) {
        uint bk = row * ((cols >> 8) * 50u) + (j >> 3) * 50u;
        float s = 0.0;
        float v[8];
        for (uint part = 0u; part < 4u; part++) {
            iq8(kind, w, grid, bk, j & 7u, part, v);
            for (uint e = 0u; e < 8u; e++) s += v[e] * x.v[xoff + j * 32u + part * 8u + e];
        }
        return s;
    }
#endif
    if (kind >= 10u) {
        uint kb = kq_blk(kind, row, cols, j);
        float s = 0.0;
        for (uint l = 0u; l < 32u; l++) s += kq_val(kind, w, kb, j & 7u, l) * x.v[xoff + j * 32u + l];
        return s;
    }
    uint bsz = iq_bsz(kind);
    uint blk = row * ((cols >> 8) * bsz) + (j >> 3) * bsz;
    return iq_dot32(kind, w, grid, blk, j & 7u, x, xoff + j * 32u);
}

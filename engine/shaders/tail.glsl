shared float hs[64u * N];

void tail(U32 o, uint base, uint nb, uint wg, uint most) {
    uint i = gl_LocalInvocationID.x;
    if (i >= 16u) return;
    uint k = i >> 3;
    for (uint t = 0u; t < most; t++) {
        uint a = t * 64u + k * 32u;
        float m = 0.0;
        for (uint j = 0u; j < 32u; j++) m = max(m, abs(hs[a + j]));
        float inv = m > 0.0 ? 127.0 / m : 0.0;
        uint c = t * 64u + i * 4u;
        uint d = (base + t) * nb * 10u;
        o.v[d + wg * 16u + i] = bytes4(ivec4(roundEven(vec4(hs[c], hs[c + 1u], hs[c + 2u], hs[c + 3u]) * inv)));
        if ((i & 7u) == 0u) {
            int sum = 0;
            for (uint j = 0u; j < 32u; j++) sum += int(roundEven(hs[a + j] * inv));
            uint e = d + nb * 8u + (wg * 2u + k) * 2u;
            o.v[e] = floatBitsToUint(m / 127.0);
            o.v[e + 1u] = floatBitsToUint(m / 127.0 * float(sum));
        }
    }
}
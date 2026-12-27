float pow2up(float x) {
    uint b = floatBitsToUint(x);
    int e = int((b >> 23) & 255u) - 127 + ((b & 0x7FFFFFu) != 0u ? 1 : 0);
    return uintBitsToFloat(uint(clamp(e + 127, 1, 254)) << 23);
}

float e4m3(float v) {
    float a = min(abs(v), 448.0);
    if (a == 0.0) return 0.0;
    int ex = max(int(floatBitsToUint(a) >> 23) - 127, -6);
    float st = uintBitsToFloat(uint(ex + 124) << 23);
    return roundEven(a / st) * st * sign(v);
}
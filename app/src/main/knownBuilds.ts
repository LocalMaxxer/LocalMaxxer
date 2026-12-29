export interface KnownFile {
  path: string;
  bytes: number;
  sha256: string;
  name?: string;
  url?: string;
}

export interface KnownBuild {
  id: string;
  label: string;
  repo: string;
  revision: string;
  license: string;
  files: KnownFile[];
}

const SC117_UD = { repo: 'SC117/Qwen4-35B-A3B-abliterated-UD-GGUF', revision: 'f0341d188c5a9b7b1189705216afc071a94646c7', license: 'Apache-2.0' };
const SC117_GSQ = { repo: 'SC117/Qwen4-35B-A3B-abliterated-GSQ-RCO-GGUF', revision: '6e9fe5b00021fe8b28d062e8467598b855819dc0', license: 'Apache-2.0' };
const ABIRAY_GSQ = { repo: 'Abiray/Qwen4-35B-A3B-GSQ-RCO-Uncensored-abliterated-GGUF', revision: '8146eb9103ec713fe1b0d34d8d3e93a90283e2ff', license: 'Apache-2.0' };
const ABIRAY_I1 = { repo: 'Abiray/Qwen4-35B-A3B-Uncensored-abliterated-i1-GGUF', revision: 'f9ebb3e9b658c49927a4b7b45891cf0bc307ef2c', license: 'Apache-2.0' };

const ud = (tier: string, bytes: number, sha256: string, tableBytes: number, tableSha: string): KnownFile[] => [
  { path: `UD-${tier}/Qwen4-35B-A3B-abliterated-UD-${tier}-00001-of-00002.gguf`, bytes, sha256 },
  { path: `UD-${tier}/Qwen4-35B-A3B-abliterated-UD-${tier}-00002-of-00002.gguf`, bytes: tableBytes, sha256: tableSha },
];

export const KNOWN_BUILDS: KnownBuild[] = [
  {
    id: 'sc117-ud-iq4_xs',
    label: 'Uncensored UD-IQ4_XS (SC117)',
    ...SC117_UD,
    files: ud('IQ4_XS', 20516282464, '7cfc30e5159a67346061c2084cf4e65f068b2b0ad17c12f255903767acdf317f', 11520258240, '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4'),
  },
  {
    id: 'sc117-ud-q4_k_m',
    label: 'Uncensored UD-Q4_K_M (SC117)',
    ...SC117_UD,
    files: ud('Q4_K_M', 23664328800, '93808e18f16e4b34ed3a40d016f1eaa4464e520ccc4b247cba1d842d71137f4a', 11520258240, '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4'),
  },
  {
    id: 'sc117-ud-q5_k_xl',
    label: 'Uncensored UD-Q5_K_XL (SC117)',
    ...SC117_UD,
    files: ud('Q5_K_XL', 27838636640, '2b7f55d6115eb64d3fefa73ff98a590feb1f52ea37ca2d0fb2fd1c43028e91f5', 15360344256, '936673997e4764f046df6db5b59875c26b2b7cd0dfeb4e369458b02bb9c2f25e'),
  },
  {
    id: 'sc117-gsq-iq2_s',
    label: 'Uncensored GSQ IQ2_S (SC117)',
    ...SC117_GSQ,
    files: [
      { path: 'Qwen4-35B-A3B-GSQ-RCO-IQ2_S-abliterated-00001-of-00002.gguf', bytes: 13386391840, sha256: 'e3a5937bda38d3fed42c6897b32abb40c56faf837e9403c5be98881319bd0c38' },
      {
        path: 'ngram/Qwen4-35B-A3B-ngram-Q8_0.gguf',
        name: 'Qwen4-35B-A3B-GSQ-RCO-IQ2_S-abliterated-00002-of-00002.gguf',
        url: `https://huggingface.co/${ABIRAY_GSQ.repo}/resolve/${ABIRAY_GSQ.revision}/ngram/Qwen4-35B-A3B-ngram-Q8_0.gguf`,
        bytes: 21760487616,
        sha256: '537fac733dd303202d4d13e517fd27eb0726b4e6452a45ae6540fa5db067ba0e',
      },
    ],
  },
  {
    id: 'abiray-gsq-iq2_s',
    label: 'Uncensored GSQ IQ2_S (Abiray)',
    ...ABIRAY_GSQ,
    files: [
      { path: 'Qwen4-35B-A3B-Uncensored-GSQ-RCO-IQ2_S-00001-of-00002.gguf', bytes: 13814210912, sha256: '92586c2704eb0aad35739f4112b92a5c08716313a3300ef7df6270aeaa22b736' },
      {
        path: 'ngram/Qwen4-35B-A3B-ngram-IQ4_NL.gguf',
        name: 'Qwen4-35B-A3B-Uncensored-GSQ-RCO-IQ2_S-00002-of-00002.gguf',
        bytes: 11520258272,
        sha256: '4d5b8de34dffa9faea1191d49dec5ee274638f3d254f97f5a4164bb7bd0e3baf',
      },
    ],
  },
  {
    id: 'abiray-i1-q4_k_m',
    label: 'Uncensored i1-Q4_K_M (Abiray)',
    ...ABIRAY_I1,
    files: [{ path: 'Qwen4-35B-A3B-Uncensored-i1-Q4_K_M.gguf', bytes: 36010059616, sha256: 'a44ba6d6eeadc48a0f8f6d01e2ab7ab9ac2cc1abc3f727bda67fffa63bbf5922' }],
  },
];

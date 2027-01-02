import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { ModelInfo } from './finder';

export interface FileSpec {
  path: string;
  bytes: number;
  sha256: string;
  url?: string;
  gz?: boolean;
}

export interface VariantSpec {
  model: string;
  id: string;
  label: string;
  note: string;
  repo: string;
  revision: string;
  dir: string;
  files: FileSpec[];
  after?: string;
  spare?: number;
  drafter?: boolean;
  eyes?: boolean;
  info?: ModelInfo;
  from?: string[];
}

export const VARIANTS: VariantSpec[] = [
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_iq2_xxs_35',
    label: 'Compact 2-bit',
    note: 'UD-IQ2_XXS from Unsloth, made for 16 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: 'b068eeccbecff93347583944ec4d42bca763b8ce',
    dir: 'unsloth-UD-IQ2_XXS-35',
    files: [
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf', bytes: 12396617824, sha256: 'ec9685f94d5e0340e5a13c1064d6aaaf0b595fc7720ac4c2bc808fc5a5d5fa80' },
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00002-of-00002.gguf', bytes: 11520258240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_q3_k_xl_35',
    label: 'Standard 3-bit',
    note: 'UD-Q3_K_XL from Unsloth, made for 24 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: 'b068eeccbecff93347583944ec4d42bca763b8ce',
    dir: 'unsloth-UD-Q3_K_XL-35',
    files: [
      { path: 'UD-Q3_K_XL/Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf', bytes: 19360743520, sha256: '00a6fed8ad4548162940ba7e112ab9150f416fd452da5b78394bfc043aa9b5be' },
      { path: 'UD-Q3_K_XL/Qwen4-35B-A3B-UD-Q3_K_XL-00002-of-00002.gguf', bytes: 11520258240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_q4_k_xl_35',
    label: 'High 4-bit',
    note: 'UD-Q4_K_XL from Unsloth, made for 32 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: 'b068eeccbecff93347583944ec4d42bca763b8ce',
    dir: 'unsloth-UD-Q4_K_XL-35',
    files: [
      { path: 'UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf', bytes: 25096552544, sha256: 'a890a0e126b81d9718d67d35f848c6e92d63d25e34984d4d2d663cedb40fd9ce' },
      { path: 'UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf', bytes: 11520258240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'q4_k_m',
    label: 'Standard 4-bit',
    note: 'Q4_K_M from ggml-org',
    repo: 'ggml-org/Qwen4-35B-A3B-GGUF',
    revision: 'a13293c9b6e09d4a3d767b3f5cad8e0b8491eb11',
    dir: 'ggml-org-Q4_K_M',
    files: [
      { path: 'Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf', bytes: 10948032, sha256: '3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c' },
      { path: 'Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf', bytes: 27989660224, sha256: '5adee87dac6970b651dae0221d822f8ffbe99f3dbd49b9f654c750ae091a0634' },
      { path: 'Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf', bytes: 4897230240, sha256: '70d8ede707bb6c36bdd91c3d728b76378e61a991177cdcc7b65bee70dde5f5e7' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_iq2_xxs',
    label: 'Compact 2-bit, first version',
    note: 'UD-IQ2_XXS from Unsloth, made for 16 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: '252c8a4e6592fd0e6e9a603f0230eb55eddcbe5c',
    dir: 'unsloth-UD-IQ2_XXS',
    files: [
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf', bytes: 11876524128, sha256: 'a3279790ac5ed52479275f9d7877f473f98261620541184d51a46d4414e2cc3b' },
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00002-of-00002.gguf', bytes: 11520258240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_q5_k_m',
    label: 'High 5-bit',
    note: 'UD-Q5_K_M from Unsloth, made for 32 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: '3260a77d6f04ad2a5b227b1915b6a1d148140fad',
    dir: 'unsloth-UD-Q5_K_M',
    files: [
      { path: 'UD-Q5_K_M/Qwen4-35B-A3B-UD-Q5_K_M-00001-of-00002.gguf', bytes: 27017822816, sha256: 'c771c1adb2327a9948a272853e727b2e416a2e8f05b1f2dd4dfc73a9cb05db5d' },
      { path: 'UD-Q5_K_M/Qwen4-35B-A3B-UD-Q5_K_M-00002-of-00002.gguf', bytes: 15360344256, sha256: '936673997e4764f046df6db5b59875c26b2b7cd0dfeb4e369458b02bb9c2f25e' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'q8_0',
    label: 'Near-lossless 8-bit',
    note: 'Q8_0 from ggml-org, made for 64 GB RAM',
    repo: 'ggml-org/Qwen4-35B-A3B-GGUF',
    revision: 'a13293c9b6e09d4a3d767b3f5cad8e0b8491eb11',
    dir: 'ggml-org-Q8_0',
    files: [
      { path: 'Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf', bytes: 10948032, sha256: 'b03df4acf9c15005f646f0fe5800e08f6612d8e91542037c5efec740752afe97' },
      { path: 'Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf', bytes: 42619392576, sha256: '3c4409015f3c39342f41797094ba5d0789c4001c8cf5ad0162292f9737146ff7' },
      { path: 'Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf', bytes: 6373625248, sha256: '1711040e2f336c3772a028c25efd184327278ee07461ae4f2e913da883f15a8d' },
    ],
  },
];

const WHISPER = { repo: 'ggerganov/whisper.cpp', revision: '5359861c739e955e79d9a303bcbc70fb988958b1' };
VARIANTS.push(
  { model: 'whisper', id: 'base', label: 'Whisper Base', note: '148 MB · fastest, good for clear speech', ...WHISPER, dir: 'base', files: [{ path: 'ggml-base.bin', bytes: 147951465, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' }] },
  { model: 'whisper', id: 'small', label: 'Whisper Small', note: '488 MB · more accurate, still quick', ...WHISPER, dir: 'small', files: [{ path: 'ggml-small.bin', bytes: 487601967, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b' }] },
  { model: 'whisper', id: 'turbo', label: 'Whisper Large v3 Turbo', note: '574 MB · most accurate, slower on CPU', ...WHISPER, dir: 'turbo', files: [{ path: 'ggml-large-v3-turbo-q5_0.bin', bytes: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' }] },
);

if (process.platform === 'darwin' && process.arch === 'arm64') {
  VARIANTS.push({
    model: 'whisper', id: 'uz', label: 'TinyASR Uzbek', note: '41 MB · made for Uzbek, very fast', repo: 'TelegramMessenger/TinyASR', revision: '92e3cd22052e233b2eec70f91f5fafb6ceda338b', dir: 'uz',
    files: [
      { path: 'models/uz.tzf', bytes: 39151265, sha256: '1d792a998e99f902e9fb5222efcbf9c0672bcd933f7b547f796dc5e29586058a', gz: true },
      { path: 'models/silero_vad.onnx', bytes: 2204103, sha256: 'f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31', gz: true },
    ],
  });
}

VARIANTS.push(
  { model: 'lfm2.5-8b-a1b', id: 'LiquidAI-Q4_K_M', label: 'Q4_K_M · 4-bit', note: 'Q4_K_M from LiquidAI · 5.2 GB', repo: 'LiquidAI/LFM2.5-8B-A1B-GGUF', revision: '49c14831707011e64d70b2ebd8462ba08d608434', dir: 'LiquidAI-Q4_K_M', files: [{ path: 'LFM2.5-8B-A1B-Q4_K_M.gguf', bytes: 5155564768, sha256: '4923ec14f06b968b74d663e5949867d2d9c3bf13a20b8be1a9f9af39989b2bb0' }] },
);

VARIANTS.push(
  { model: 'qwen4-35b-a3b', id: 'eyes', eyes: true, label: 'Vision', note: '614 MB · lets the model see pictures', repo: 'ggml-org/Qwen4-35B-A3B-GGUF', revision: '3491e7cd686ae33d406931faf76db98fc6cb9c06', dir: 'eyes', files: [{ path: 'mmproj-Qwen4-35B-A3B-Q8_0.gguf', bytes: 614194208, sha256: 'a9a7a9f782a7865bf7df063814d0c7914d4c726979c397f9bcad7bd8a79cc491' }] },
  { model: 'qwen4-35b-a3b', id: 'turbo', drafter: true, label: 'Turbo drafter', note: '790 MB · speculative drafter (DFlash2)', repo: 'RadixArk/Qwen4-35B-A3B-Dflash2', revision: '162f0a55c9d0649a91eaf7d4514df15f6c5c95c8', dir: 'turbo', files: [{ path: 'config.json', bytes: 2072, sha256: '62812584d0cb5a1824a8141d7996cd546a97df952fe785a8e6e0c07e96a0801f' }, { path: 'model.safetensors', bytes: 790326352, sha256: '50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d' }] },
);

VARIANTS.push(
  { model: 'qwen-image-2.1-turbo', id: 'dit', label: 'Image model · 4-bit', note: '4.2 GB · Qwen-Image-2.1 Turbo, made for 8 GB graphics cards', repo: 'unsloth/Qwen-Image-2.1-Turbo-GGUF', revision: 'bd53e520a64472adaff780da0b2f2d7eb1605e30', dir: 'dit', files: [{ path: 'qwen-image-2.1-turbo-Q4_K_M.gguf', bytes: 4199565120, sha256: '8940e8b522af886e0c0f5afddf720e82dd223cb9a43580b5f61c4d740452ac20' }] },
  { model: 'qwen-image-2.1-turbo', id: 'dit-q8', label: 'Image model · 8-bit', note: '7.6 GB · Qwen-Image-2.1 Turbo, sharper, for 12 GB graphics cards', repo: 'unsloth/Qwen-Image-2.1-Turbo-GGUF', revision: 'bd53e520a64472adaff780da0b2f2d7eb1605e30', dir: 'dit-q8', files: [{ path: 'qwen-image-2.1-turbo-Q8_0.gguf', bytes: 7640860480, sha256: '399d2ddc3636f36456e2f5bfa57187da4e38721bc046430317f42a9eab5b1712' }] },
  { model: 'qwen-image-2.1-turbo', id: 'te', label: 'Prompt reader', note: '5.0 GB · Qwen3-VL 8B, 4-bit', repo: 'unsloth/Qwen3-VL-8B-Instruct-GGUF', revision: 'b93a7ee713758252c555be4210c00540df954dc2', dir: 'te', files: [{ path: 'Qwen3-VL-8B-Instruct-Q4_K_M.gguf', bytes: 5027785568, sha256: '108e7ff92b78eefd3db4741885104acba514255c11b617d3c7b197a5f46efe89' }] },
  { model: 'qwen-image-2.1-turbo', id: 'vae', label: 'Image decoder', note: '676 MB · turns the result into pixels', repo: 'unsloth/Qwen-Image-2.1-FP8', revision: 'bb21a8ba7f0371c19ad1f72c82a5e8fc10f39939', dir: 'vae', files: [{ path: 'vae/qwen_image_2.1_vae_bf16.safetensors', bytes: 675508656, sha256: '71879ffd5321e6d10c3c87513e2b474b1252efa7f3dec2969214a9bf06a6dd5c' }] },
);

VARIANTS.push(
  { model: 'pictures', id: 'te', label: 'Prompt reader', note: '2.5 GB · Qwen3 4B, 4-bit', repo: 'Qwen/Qwen3-4B-GGUF', revision: 'bc640142c66e1fdd12af0bd68f40445458f3869b', dir: 'te', files: [{ path: 'Qwen3-4B-Q4_K_M.gguf', bytes: 2497280256, sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5' }] },
  { model: 'pictures', id: 'vae', label: 'Image decoder', note: '335 MB · turns the result into pixels', repo: 'Comfy-Org/z_image_turbo', revision: '6fc90a3b1b653e935a0d175e260736de25b84df5', dir: 'vae', files: [{ path: 'split_files/vae/ae.safetensors', bytes: 335304388, sha256: 'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38' }] },
  { model: 'pictures', id: 'vae2', label: 'Image decoder', note: '336 MB · turns the result into pixels', repo: 'Comfy-Org/flux2-klein-4B', revision: '5b3abca5c0dc1ecd4eaf3340868d09063fc1c965', dir: 'vae2', files: [{ path: 'split_files/vae/flux2-vae.safetensors', bytes: 336211292, sha256: '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3' }] },
);

const H3 = { model: 'minimax-h3' };
const H3U = { repo: 'unsloth/MiniMax-H3-GGUF', revision: 'babc040eff0084465460ead58fdb8ec44296f8dd' };
VARIANTS.push(
  { ...H3, id: 'dit', label: 'Q4_0', note: 'Video model', repo: 'molbal/MiniMax-H3-Turbo-GGUF', revision: '0d2775ed26fc79ed6acc92a3511a8e85190e4ee4', dir: 'dit', files: [{ path: 'minimax_h3_fl2v_turbo_4step_v1.0_768p_Q4_0.gguf', bytes: 11387241184, sha256: '094d070ef2834e4a240394d1ce290e2d513eb37a00a36bd8ecab9d94d0be6676' }] },
  { ...H3, ...H3U, id: 'te', label: 'Prompt reader', note: 'Video prompt reader', dir: 'te', files: [{ path: 'qwen3vl_32b_minimax_h3-Q4_K_M.gguf', bytes: 18218065024, sha256: '11e6efe70a57ce7f4838c47bdbd1a1c4b8ce10e2b7747f1b065990b70f4b05fc' }] },
  { ...H3, id: 'tok', label: 'Prompt words', note: 'Video prompt words', repo: 'MiniMaxAI/MiniMax-H3', revision: '12253298adb81e36757eabebb81d2ba1c0cc70cc', dir: 'tok', files: [{ path: 'text_encoder/tokenizer.json', bytes: 7032403, sha256: 'a5d85b6dcc535e6b93115a9ef287e6132fdbf30270da6218194ba742261173c7' }] },
  { ...H3, ...H3U, id: 'vae', label: 'Decoder', note: 'Video and sound decoder', dir: 'vae', files: [{ path: 'vae/minimax_h3_video_vae_fp16.safetensors', bytes: 5207808496, sha256: '7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522' }, { path: 'vae/minimax_h3_audio_vae_fp32.safetensors', bytes: 605254808, sha256: '8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48' }] },
);
const FILM = { model: 'movies' };
const FILMS: VariantSpec[] = [
  { ...FILM, id: 'wan-turbo', label: 'Q4_K_M', note: 'Video model', repo: 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF', revision: '9873ba175b4b204a81f4a43c9644e6c385ee4459', dir: 'wan-turbo', files: [{ path: 'Wan2_2-TI2V-5B-Turbo-Q4_K_M.gguf', bytes: 3437927136, sha256: '13b3bee8fcafd9f9a3778ed1a0ca973f4a7d152094ea305f8384b0abd7e1ad51' }] },
  { ...FILM, id: 'te', label: 'Prompt reader', note: 'Video prompt reader', repo: 'city96/umt5-xxl-encoder-gguf', revision: 'b535255bee98c2b0a59ea7c0ae2dcd0c6657b3b7', dir: 'te', files: [{ path: 'umt5-xxl-encoder-Q4_K_M.gguf', bytes: 3655145312, sha256: '17cf97a5bbbc60a646d6105b832b6f657ce904a8a1ad970e4b59df0c67584a40' }] },
  { ...FILM, id: 'vae', label: 'Decoder', note: 'Video decoder', repo: 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged', revision: '5df3a4a3ed0628002308022198249dbbbd045d09', dir: 'vae', files: [{ path: 'split_files/vae/wan2.2_vae.safetensors', bytes: 1409400960, sha256: 'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156' }] },
];
VARIANTS.push(...FILMS);
const FREEQ = { model: 'qwen4-35b-a3b-uncensored', repo: 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', revision: '15a106ab34b68be0f4198355b9292c4d92fa9a3b' };
VARIANTS.push(
  { ...FREEQ, id: 'q4_k_m', label: 'Standard 4-bit', note: 'Q4_K_M from AtomicChat', dir: 'AtomicChat-Q4_K_M', files: [{ path: 'Qwen4-35B-A3B-Uncensored-AD-Q4_K_M-00001-of-00002.gguf', bytes: 24496398624, sha256: '0348b2cef11d8364a3c24da4ff85bcedda56e1d2bf32a8c6920f3045b107eb82' }, { path: 'Qwen4-35B-A3B-Uncensored-AD-Q4_K_M-00002-of-00002.gguf', bytes: 14080315584, sha256: '4efe6316660dd33f098820555c7f94b5c4d8c895421185b228314be08c8fd651' }] },
  { ...FREEQ, id: 'iq2_xxs', label: 'Compact 2-bit', note: 'IQ2_XXS from AtomicChat, made for 16 GB RAM', dir: 'AtomicChat-IQ2_XXS', files: [{ path: 'Qwen4-35B-A3B-Uncensored-AD-IQ2_XXS-00001-of-00002.gguf', bytes: 11619170592, sha256: '826c0e808837462bef133e96af5e3d32d36ad73d2b55aa73287af796e2ae1597' }, { path: 'Qwen4-35B-A3B-Uncensored-AD-IQ2_XXS-00002-of-00002.gguf', bytes: 11520258240, sha256: '49b857ad091ade192fedea77effbb613853803ec78cfef2a021d0502106ad089' }] },
  { ...FREEQ, id: 'q5_k_m', label: 'High 5-bit', note: 'Q5_K_M from AtomicChat, made for 32 GB RAM', dir: 'AtomicChat-Q5_K_M', files: [{ path: 'Qwen4-35B-A3B-Uncensored-AD-Q5_K_M-00001-of-00002.gguf', bytes: 28292243744, sha256: '59f5ab174851114b90f556ecd40520cbaa04dd2053b5c89bf5bdc78f9cff57bc' }, { path: 'Qwen4-35B-A3B-Uncensored-AD-Q5_K_M-00002-of-00002.gguf', bytes: 15360344256, sha256: '936673997e4764f046df6db5b59875c26b2b7cd0dfeb4e369458b02bb9c2f25e' }] },
  { ...FREEQ, id: 'q8_0', label: 'Near-lossless 8-bit', note: 'Q8_0 from AtomicChat, made for 64 GB RAM', dir: 'AtomicChat-Q8_0', files: [{ path: 'Qwen4-35B-A3B-Uncensored-Q8_0-00001-of-00002.gguf', bytes: 38232744224, sha256: '66e3792b6bfccd284bc29cf8d59f436e01962caef4c3bb77940f2a4e09c14e98' }, { path: 'Qwen4-35B-A3B-Uncensored-Q8_0-00002-of-00002.gguf', bytes: 21760487616, sha256: '537fac733dd303202d4d13e517fd27eb0726b4e6452a45ae6540fa5db067ba0e' }] },
);
const NEMO = { model: 'nemochonk-nano-95b', repo: 'unsloth/NemoChonk-Nano-95B-A7B-Preview-GGUF', revision: '230bd63684ec5070de38c6feecec8ce2767de429' };
export const NANO_DRAFT = { id: 'turbo', drafter: true, label: 'Turbo drafter', note: '1.1 GB · speculative drafter (DFlash2)', repo: 'tlwu/NemoChonk-Nano-95B-A7B-DFlash2', revision: '9ab9d4aa5aa89e631f4f2e8b640e96e03943abd6', dir: 'turbo', files: [{ path: 'config.json', bytes: 1234, sha256: '4503db6fc925dc2df52ffd43067e93304b526c1e0c46a9d72ca1ab7c77bba2d3' }, { path: 'model.safetensors', bytes: 1119685744, sha256: '928390b772c95b052c76b27d497ac7e5ba568f4556c11dc439517a38f58bcf53' }] };
export const MUSE_DRAFT = { id: 'turbo', drafter: true, label: 'Turbo drafter', note: '1.9 GB · speculative drafter (DFlash2)', repo: 'unsloth/Muse-Glimmer-1.5-30B-GGUF', revision: '3fd47b689ebdc2e160b537717cae869a85e1811a', dir: 'turbo', files: [{ path: 'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf', bytes: 1883987232, sha256: '06617fd223cfaaa9ced6eb06d926a63e28b91f3ddfe9601de39933203f0e4be9' }] };
const MUSE = { model: 'muse-glimmer-1.5-30b', repo: 'unsloth/Muse-Glimmer-1.5-30B-GGUF', revision: '3fd47b689ebdc2e160b537717cae869a85e1811a' };
VARIANTS.push(
  { ...NEMO, id: 'ud_iq2_xxs', label: 'UD-IQ2_XXS', note: 'UD-IQ2_XXS from Unsloth', dir: 'unsloth-UD-IQ2_XXS', files: [{ path: 'NemoChonk-Nano-95B-A7B-Preview-UD-IQ2_XXS.gguf', bytes: 26760020512, sha256: '72a642e0b534291b6af359d08813d31d674d33cd0c5312ee035c0dc081b55839' }] },
  {
    ...NEMO, id: 'ud_q4_k_xl', label: 'UD-Q4_K_XL', note: 'UD-Q4_K_XL from Unsloth', dir: 'unsloth-UD-Q4_K_XL', files: [
      { path: 'UD-Q4_K_XL/NemoChonk-Nano-95B-A7B-Preview-UD-Q4_K_XL-00001-of-00002.gguf', bytes: 49524185280, sha256: 'acaa1922b5c5ec587179a7781ae1d144a985b7929406e9a21c4d59dc0a594c8d' },
      { path: 'UD-Q4_K_XL/NemoChonk-Nano-95B-A7B-Preview-UD-Q4_K_XL-00002-of-00002.gguf', bytes: 3858659584, sha256: 'c874ab8b2eac25887ac94889ef1bf966f91945e35f107f020d1f1b84b94ff5c4' },
    ],
  },
  { ...NEMO, id: 'eyes', eyes: true, label: 'Vision', note: '3.4 GB · lets the model see pictures', dir: 'eyes', files: [{ path: 'mmproj-BF16.gguf', bytes: 3375479264, sha256: '6bbdcc3e5c69bc909d19fbd9f7eaaf35096018354398ec723198d932b0b1087b' }] },
  { ...NEMO, ...NANO_DRAFT },
  { ...MUSE, id: 'ud_iq2_xxs', label: 'UD-IQ2_XXS', note: 'UD-IQ2_XXS from Unsloth', dir: 'unsloth-UD-IQ2_XXS', files: [{ path: 'Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf', bytes: 10740580128, sha256: 'e47bd96abd79f277b86a73869b8cdcd29236b8a3a292940aff608cf5ea921339' }] },
  { ...MUSE, id: 'ud_iq3_xxs', label: 'UD-IQ3_XXS', note: 'UD-IQ3_XXS from Unsloth', dir: 'unsloth-UD-IQ3_XXS', files: [{ path: 'Muse-Glimmer-1.5-30B-UD-IQ3_XXS.gguf', bytes: 13124419872, sha256: '918bf98a2073289dae48e07bfcd3de764140a68ae1fda41e472cc99328ad4de1' }] },
  { ...MUSE, id: 'ud_q4_k_xl', label: 'UD-Q4_K_XL', note: 'UD-Q4_K_XL from Unsloth', dir: 'unsloth-UD-Q4_K_XL', files: [{ path: 'Muse-Glimmer-1.5-30B-UD-Q4_K_XL.gguf', bytes: 15686273120, sha256: '638bff03d01a73b9a6efb869f8044e629f42664e947d1fc41956cdc192d584fa' }] },
  { ...MUSE, id: 'q8_0', label: 'Q8_0', note: 'Q8_0 from Unsloth', dir: 'unsloth-Q8_0', files: [{ path: 'Muse-Glimmer-1.5-30B-Q8_0.gguf', bytes: 29612982336, sha256: '3ecb6a111c87cd1ebf51898b2f5472d2d4faeb639ca9dfa058d34fac19a3e77f' }] },
  { ...MUSE, id: 'eyes', eyes: true, label: 'Vision', note: '2.1 GB · lets the model see pictures', dir: 'eyes', files: [{ path: 'mmproj-Muse-Glimmer-1.5-30B-Q8_0.gguf', bytes: 2055298080, sha256: 'c4710bf65bd1434e801932207a8912944b0b00153c748949fd76b266f7e5eb48' }] },
  { ...MUSE, ...MUSE_DRAFT },
);

const LEX = 'https://raw.githubusercontent.com/hexgrad/misaki/fba1236595f2d2bf21d414ba6e57d25256afada3/misaki/data/';
VARIANTS.push({
  model: 'kokoro',
  id: 'v1',
  label: 'Narrator voices',
  note: '340 MB · US and UK, male and female, for videos',
  repo: 'hexgrad/Kokoro-82M',
  revision: 'f3ff3571791e39611d31c381e3a41a3af07b4987',
  dir: 'v1',
  files: [
    { path: 'kokoro-v1_0.pth', bytes: 327212226, sha256: '496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4' },
    { path: 'voices/am_michael.pt', bytes: 523435, sha256: '9a443b79a4b22489a5b0ab7c651a0bcd1a30bef675c28333f06971abbd47bd37' },
    { path: 'voices/af_heart.pt', bytes: 523425, sha256: '0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff' },
    { path: 'voices/bm_george.pt', bytes: 523430, sha256: 'f1bc812213dc59774769e5c80004b13eeb79bd78130b11b2d7f934542dab811b' },
    { path: 'voices/bf_emma.pt', bytes: 523420, sha256: 'd0a423deabf4a52b4f49318c51742c54e21bb89bbbe9a12141e7758ddb5da701' },
    { path: 'us_gold.json', bytes: 3000469, sha256: 'dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f', url: LEX + 'us_gold.json' },
    { path: 'us_silver.json', bytes: 3099517, sha256: 'de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475', url: LEX + 'us_silver.json' },
    { path: 'gb_gold.json', bytes: 2838552, sha256: '29e62f4b60261c88f7f3c2c7811ca3825978948090b72d2b27d565b729282f71', url: LEX + 'gb_gold.json' },
    { path: 'gb_silver.json', bytes: 3663898, sha256: '48131e2d92ccc41655f4543e87e0f938e71463eb5a54be7f0693bb712ebb6bce', url: LEX + 'gb_silver.json' },
  ],
});
const DEEPSEEK = 'https://github.com/LocalMaxxer/LocalMaxxer/releases/download/v0.3.0/';
VARIANTS.push({
  model: 'deepseek-v4.1-flash',
  id: 'ud_iq1_s',
  label: 'UD-IQ1_S',
  note: 'UD-IQ1_S from Unsloth',
  repo: 'unsloth/DeepSeek-V4.1-Flash-1214-GGUF',
  revision: 'd84dcdef7b153330554f89c54070152486b12b8f',
  dir: 'unsloth-UD-IQ1_S',
  after: 'deepseek',
  spare: 6e9,
  files: [
    { path: 'starts.bin', bytes: 74201784, sha256: '25a4240aed4f814383e6d98f2b7b6832f22f7f4d0618924c78e797c77a85ceb3', url: DEEPSEEK + 'deepseek-v4.1-flash-starts.bin' },
    { path: 'standins.bin', bytes: 708771840, sha256: 'e6bbd2464a29f26971c7a973a436104425282833c0231edeb4e0a3dbde5f05ce', url: DEEPSEEK + 'deepseek-v4.1-flash-standins.bin' },
    { path: 'drafter.bin', bytes: 2139521024, sha256: 'c004f05a7b42c60f64a940122ba08bc460556b40178c2e9c3d5a02f814d5e167', url: DEEPSEEK + 'deepseek-v4.1-flash-drafter.bin' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00001-of-00005.gguf', bytes: 5782365, sha256: 'db57d7c49eae10aeb69c8b15ebfe103716b22e8bebe247de19456f3396f8c6e8' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00002-of-00005.gguf', bytes: 49120285760, sha256: 'ca57e3c3ff9bb4181b349c55e8da6ccba8ee25fa8ae5366801a3c35d227a95c5' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00003-of-00005.gguf', bytes: 48899707968, sha256: 'dc2afbeda2a6ffc1fa8a214efd8517c7f0a709885e1ae9cd8357dc29183231ce' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00004-of-00005.gguf', bytes: 24358546240, sha256: '389ee98fcaa99d103585c9bd869b8fbf9469b968697466a9b74333a79948481c' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00005-of-00005.gguf', bytes: 110595290592, sha256: '64315411878314acf0910127e2c8693ad854d37517953218bf9570ac8bff5371' },
  ],
});

const SIDES = new Set(['te', 'vae', 'vae2', 'tok']);
const SHARED: Record<string, string> = { 'qwen4-35b-a3b-uncensored': 'qwen4-35b-a3b' };

export type DlStatus = 'missing' | 'downloading' | 'checking' | 'verifying' | 'preparing' | 'paused' | 'done' | 'error';

export interface DlState {
  model: string;
  variant: string;
  label: string;
  note: string;
  status: DlStatus;
  done: number;
  total: number;
  speed: number;
  error: string | null;
  wait: string | null;
  room: { need: number; free: number } | null;
  dir: string;
  drafter: boolean;
  eyes?: boolean;
  info?: ModelInfo;
  own?: string;
}

interface Manifest {
  repo: string;
  revision: string;
  files: { file: string; bytes: number; sha256: string }[];
}

interface Report {
  pid: number;
  beat: number;
  status: DlStatus;
  done: number;
  total: number;
  speed: number;
  note: string | null;
  error: string | null;
}

interface Live {
  variant: VariantSpec;
  state: DlState;
  since: number;
  beat: number;
  heard: number;
  tries: number;
  stopping: number;
}

const POLL_MS = 500;
const SILENT_MS = 15_000;
const STOP_MS = 12_000;
const BLOCK = 4 << 20;
const STOPPED = 'The download stopped by itself. Press Try again to go on where it left off.';

const key = (v: VariantSpec) => `${v.model}/${v.id}`;
const total = (v: VariantSpec) => v.files.reduce((s, f) => s + f.bytes, 0);
const nameOf = (f: FileSpec) => path.basename(f.path);
const ENDS = ['', '.sums', '.sha', '.part', '.part.sums', '.part.sha'];
const MADE = /^(?:[\w.-]+\.pairs|start-[0-9a-f]+\.(?:bin|new|tmp)|expert-usage\.(?:bin|tmp|new)|opening\.(?:bin|new|tmp)|place\.json)$/;

function ownManifest(raw: string): Manifest | null {
  try {
    const m = JSON.parse(raw.replace(/^\uFEFF/, '')) as Manifest;
    return m && typeof m.repo === 'string' && typeof m.revision === 'string' && Array.isArray(m.files) && m.files.every((f) => f && typeof f.sha256 === 'string') ? m : null;
  } catch {
    return null;
  }
}
const RUNNING: DlStatus[] = ['downloading', 'checking', 'verifying', 'preparing'];

function fileUrl(v: VariantSpec, f: FileSpec): string {
  return f.url ?? `https://huggingface.co/${v.repo}/resolve/${v.revision}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
}

async function size(p: string): Promise<number> {
  try {
    return (await fsp.stat(p)).size;
  } catch {
    return -1;
  }
}

async function partDone(final: string, bytes: number): Promise<number> {
  const have = await size(final + '.part');
  if (have <= 0) return 0;
  let sums: Buffer;
  try {
    sums = await fsp.readFile(final + '.part.sums');
  } catch {
    return Math.min(have, bytes);
  }
  let done = 0;
  for (let i = 0; i * 16 + 16 <= sums.length; i++) {
    if (sums.readBigUInt64LE(i * 16) || sums.readBigUInt64LE(i * 16 + 8)) done += Math.min(BLOCK, bytes - i * BLOCK);
  }
  return Math.max(0, Math.min(done, bytes));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface DownloaderPaths {
  home: () => string;
  engine: () => string;
  app: () => string;
}

export class Downloads extends EventEmitter {
  private states = new Map<string, DlState>();
  private live = new Map<string, Live>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private extra: VariantSpec[] | null = null;

  constructor(private root: () => string, private catalogFile: () => string, private paths: DownloaderPaths) {
    super();
  }

  private extras(): VariantSpec[] {
    if (this.extra) return this.extra;
    try {
      const raw = JSON.parse(fs.readFileSync(this.catalogFile(), 'utf8')) as VariantSpec[];
      this.extra = Array.isArray(raw) ? raw.filter((v) => v && typeof v.model === 'string' && typeof v.id === 'string' && Array.isArray(v.files)) : [];
    } catch {
      this.extra = [];
    }
    return this.extra;
  }

  private saveExtras(): void {
    try {
      fs.mkdirSync(path.dirname(this.catalogFile()), { recursive: true });
      fs.writeFileSync(this.catalogFile(), JSON.stringify(this.extras(), null, 1));
    } catch {
    }
  }

  all(): VariantSpec[] {
    return [...VARIANTS, ...this.extras().filter((e) => !VARIANTS.some((x) => x.model === e.model && x.id === e.id))];
  }

  register(v: VariantSpec): void {
    if (!/^[A-Za-z0-9._-]+$/.test(v.model) || !/^[A-Za-z0-9._-]+$/.test(v.id) || !/^[A-Za-z0-9._-]+$/.test(v.dir)) throw new Error('bad variant name');
    if (VARIANTS.some((x) => x.model === v.model && x.id === v.id)) return;
    const list = this.extras();
    const i = list.findIndex((x) => x.model === v.model && x.id === v.id);
    if (i >= 0) list[i] = v;
    else list.push(v);
    this.saveExtras();
  }

  unregister(model: string, variant: string): void {
    const list = this.extras();
    const i = list.findIndex((x) => x.model === model && x.id === variant);
    if (i >= 0) {
      list.splice(i, 1);
      this.saveExtras();
    }
  }

  private async traces(dir: string, names: string[]): Promise<{ files: string[]; empty: string[] }> {
    const files = new Set<string>();
    for (const n of names) for (const end of ENDS) files.add(path.join(dir, n + end));
    if (ownManifest(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => ''))) for (const n of ['manifest.json', 'manifest.json.tmp', 'manifest.json.new']) files.add(path.join(dir, n));
    for (const n of await fsp.readdir(dir).catch(() => [] as string[])) if (MADE.test(n)) files.add(path.join(dir, n));
    const pack = path.join(dir, 'dense');
    const packed = names.includes('drafter.bin') ? await fsp.readdir(pack).catch(() => [] as string[]) : [];
    for (const n of packed) files.add(path.join(pack, n));
    return { files: [...files], empty: [...(packed.length ? [pack] : []), dir, path.dirname(dir)] };
  }

  async ownFiles(root: string = this.root()): Promise<{ files: string[]; empty: string[] }> {
    const dirs = new Map<string, Set<string>>();
    const add = (dir: string, names: string[]) => {
      const had = dirs.get(dir) ?? new Set<string>();
      for (const n of names) had.add(n);
      dirs.set(dir, had);
    };
    for (const v of this.all()) add(path.join(root, v.model, v.dir), v.files.map(nameOf));
    const folders = async (p: string) => (await fsp.readdir(p, { withFileTypes: true }).catch(() => [] as fs.Dirent[])).filter((d) => d.isDirectory()).map((d) => path.join(p, d.name));
    for (const model of await folders(root)) {
      for (const dir of await folders(model)) {
        const m = ownManifest(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => ''));
        if (m) add(dir, m.files.map((f) => f.file).filter((n) => typeof n === 'string' && n !== '..' && n !== '.' && n === path.basename(n)));
      }
    }
    const out = { files: [] as string[], empty: [] as string[] };
    for (const [dir, names] of dirs) {
      const t = await this.traces(dir, [...names]);
      out.files.push(...t.files);
      out.empty.push(...t.empty);
    }
    return out;
  }

  folder(model: string, variant: string): string | null {
    const v = this.find(model, variant);
    return v ? this.dirOf(v) : null;
  }

  find(model: string, variant: string): VariantSpec | undefined {
    return this.all().find((v) => v.model === model && v.id === variant);
  }

  private dirOf(v: VariantSpec): string {
    return path.join(this.root(), v.model, v.dir);
  }

  private jobOf(v: VariantSpec): string {
    return path.join(this.paths.home(), `${v.model}__${v.id}.json`);
  }

  private async readManifest(v: VariantSpec): Promise<Manifest | null> {
    try {
      const raw = (await fsp.readFile(path.join(this.dirOf(v), 'manifest.json'), 'utf8')).replace(/^\uFEFF/, '');
      const m = JSON.parse(raw) as Manifest;
      return m && Array.isArray(m.files) ? m : null;
    } catch {
      return null;
    }
  }

  private async isVerified(v: VariantSpec, f: FileSpec, m: Manifest | null): Promise<boolean> {
    if (!m || !m.files.some((x) => x.file === nameOf(f) && x.sha256 === f.sha256 && x.bytes === f.bytes)) return false;
    return (await size(path.join(this.dirOf(v), nameOf(f)))) === f.bytes;
  }

  private base(v: VariantSpec): DlState {
    return { model: v.model, variant: v.id, label: v.label, note: v.note, status: 'missing', done: 0, total: total(v), speed: 0, error: null, wait: null, room: null, dir: this.dirOf(v), drafter: !!v.drafter || !!v.eyes, eyes: v.eyes, info: v.info, own: v.from?.[0] };
  }

  private async share(v: VariantSpec): Promise<number> {
    let got = 0;
    for (const f of v.files) {
      const to = path.join(this.dirOf(v), nameOf(f));
      if ((await size(to)) >= 0 || (await size(to + '.part')) >= 0) continue;
      for (const x of this.all()) {
        const g = x === v || x.model !== v.model || x.from ? undefined : x.files.find((y) => y.sha256 === f.sha256 && y.bytes === f.bytes);
        if (!g || !(await this.isVerified(x, g, await this.readManifest(x)))) continue;
        const ok = await fsp.link(path.join(this.dirOf(x), nameOf(g)), to).then(() => true, () => false);
        if (ok) {
          got += f.bytes;
          break;
        }
      }
    }
    return got;
  }

  private async scanOwn(v: VariantSpec): Promise<DlState> {
    const s = this.base(v);
    s.dir = path.dirname(v.from![0]);
    for (const [i, p] of v.from!.entries()) {
      if ((await size(p)) === v.files[i].bytes) continue;
      s.status = 'error';
      s.error = 'The file is not where it was, or it was changed.';
      return s;
    }
    const place = path.join(this.dirOf(v), 'place.json');
    const text = JSON.stringify({ file: v.from![0] });
    if ((await fsp.readFile(place, 'utf8').catch(() => '')) !== text) {
      await fsp.mkdir(this.dirOf(v), { recursive: true });
      await fsp.writeFile(place, text);
    }
    s.done = s.total;
    s.status = 'done';
    return s;
  }

  async scan(v: VariantSpec): Promise<DlState> {
    if (v.from) return this.scanOwn(v);
    const now = this.live.get(key(v));
    if (now) return now.state;
    const before = this.states.get(key(v));
    const m = await this.readManifest(v);
    let done = 0;
    let part = 0;
    let complete = true;
    for (const f of v.files) {
      if (await this.isVerified(v, f, m)) {
        done += f.bytes;
        continue;
      }
      complete = false;
      part += await partDone(path.join(this.dirOf(v), nameOf(f)), f.bytes);
    }
    done += part;
    const begun = part > 0 || (done > 0 && fs.existsSync(this.jobOf(v) + '.begun'));
    const s = { ...this.base(v), done: complete || begun ? done : 0, status: (complete ? 'done' : begun ? 'paused' : 'missing') as DlStatus };
    if (before?.status === 'error' && !complete) {
      s.status = 'error';
      s.error = before.error;
      s.room = before.room;
    }
    this.states.set(key(v), s);
    return s;
  }

  async list(): Promise<DlState[]> {
    return Promise.all(this.all().map((v) => this.scan(v)));
  }

  busy(): boolean {
    return this.live.size > 0;
  }

  private tell(s: DlState): void {
    this.emit('state', { ...s });
  }

  private report(v: VariantSpec): Report | null {
    try {
      const r = JSON.parse(fs.readFileSync(this.jobOf(v) + '.status', 'utf8')) as Report;
      return r && typeof r.beat === 'number' && typeof r.status === 'string' ? r : null;
    } catch {
      return null;
    }
  }

  private clear(v: VariantSpec): void {
    for (const end of ['', '.status', '.stop', '.new', '.status.new', '.lock']) {
      try {
        fs.rmSync(this.jobOf(v) + end, { force: true });
      } catch {
      }
    }
  }

  private helper(): string {
    const engine = this.paths.engine();
    const st = fs.statSync(engine);
    const dir = this.paths.home();
    const end = process.platform === 'win32' ? '.exe' : '';
    const name = `lmx-download-${Math.round(st.mtimeMs).toString(36)}${end}`;
    const exe = path.join(dir, name);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(exe) || fs.statSync(exe).size !== st.size) {
      for (const old of fs.readdirSync(dir)) {
        if (!old.startsWith('lmx-download-') || old === name) continue;
        try {
          fs.rmSync(path.join(dir, old), { force: true });
        } catch {
        }
      }
      fs.copyFileSync(engine, exe + '.new');
      if (process.platform !== 'win32') fs.chmodSync(exe + '.new', 0o755);
      fs.renameSync(exe + '.new', exe);
    }
    return exe;
  }

  private launch(l: Live): void {
    const env = { ...process.env };
    if (env.APPIMAGE) delete env.LD_LIBRARY_PATH;
    const child = spawn(this.helper(), ['download', this.jobOf(l.variant)], { detached: true, stdio: 'ignore', windowsHide: true, cwd: this.paths.home(), env });
    child.on('error', () => {
      l.tries = 99;
      l.heard = 0;
    });
    child.unref();
    l.heard = Date.now();
  }

  private track(v: VariantSpec, s: DlState): Live {
    const l: Live = { variant: v, state: s, since: Date.now(), beat: 0, heard: Date.now(), tries: 0, stopping: 0 };
    this.live.set(key(v), l);
    this.states.set(key(v), s);
    this.watch();
    return l;
  }

  private watch(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.polling) return;
      this.polling = true;
      void this.poll().finally(() => (this.polling = false));
    }, POLL_MS);
  }

  private async poll(): Promise<void> {
    for (const l of [...this.live.values()]) {
      const r = this.report(l.variant);
      const now = Date.now();
      if (r && r.beat !== l.beat) {
        l.beat = r.beat;
        l.heard = now;
        if (r.status === 'done' || r.status === 'error' || r.status === 'paused') {
          await this.finish(l, r.status, r.error);
          continue;
        }
        Object.assign(l.state, { status: r.status, done: r.done, total: r.total, speed: r.speed, wait: r.note, error: null });
        this.tell(l.state);
      } else if (l.stopping && (now - l.stopping > STOP_MS || (r && !alive(r.pid)))) {
        await this.finish(l, 'paused', null);
      } else if (now - l.heard > SILENT_MS) {
        if (r && alive(r.pid) && now - l.heard < 6 * SILENT_MS) continue;
        l.tries += 1;
        if (l.tries > 3) {
          await this.finish(l, 'error', STOPPED);
          continue;
        }
        try {
          this.launch(l);
        } catch {
          await this.finish(l, 'error', STOPPED);
        }
      }
    }
    if (!this.live.size && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async finish(l: Live, status: DlStatus, error: string | null, room: DlState['room'] = null): Promise<void> {
    this.live.delete(key(l.variant));
    this.states.delete(key(l.variant));
    this.clear(l.variant);
    const s = await this.scan(l.variant);
    if (status === 'error') {
      s.status = 'error';
      s.error = error ?? STOPPED;
      s.room = room;
    }
    this.tell(s);
  }

  async resume(): Promise<void> {
    for (const v of this.all()) {
      if (this.live.has(key(v)) || !fs.existsSync(this.jobOf(v))) continue;
      const r = this.report(v);
      if (r && (r.status === 'done' || r.status === 'paused' || r.status === 'error')) {
        this.clear(v);
        this.tell(await this.scan(v));
        continue;
      }
      const s = { ...(await this.scan(v)), status: 'checking' as DlStatus, error: null };
      const l = this.track(v, s);
      this.tell(s);
      if (r && Date.now() - r.beat < SILENT_MS && alive(r.pid)) continue;
      try {
        this.launch(l);
      } catch {
        await this.finish(l, 'error', STOPPED);
      }
    }
  }

  sideParts(model: string): string[] {
    return VARIANTS.filter((v) => v.model === model && SIDES.has(v.id)).map((v) => v.id);
  }

  helpers(model: string): { model: string; id: string; users: string[] }[] {
    const home = SHARED[model] ?? model;
    const users = [home, ...Object.keys(SHARED).filter((k) => SHARED[k] === home)];
    return this.all().filter((x) => x.model === home && (x.drafter || x.eyes)).map((v) => ({ model: home, id: v.id, users }));
  }

  drafter(model: string): { model: string; id: string; users: string[] } | null {
    const home = SHARED[model] ?? model;
    const v = this.all().find((x) => x.model === home && x.drafter);
    return v ? { model: home, id: v.id, users: [home, ...Object.keys(SHARED).filter((k) => SHARED[k] === home)] } : null;
  }

  pause(model: string, variant: string): void {
    const l = this.live.get(`${model}/${variant}`);
    if (!l || l.stopping) return;
    l.stopping = Date.now();
    try {
      fs.writeFileSync(this.jobOf(l.variant) + '.stop', '');
    } catch {
    }
  }

  pauseAll(): void {
    for (const l of [...this.live.values()]) this.pause(l.variant.model, l.variant.id);
  }

  private async stopped(k: string): Promise<void> {
    const until = Date.now() + STOP_MS + 2000;
    while (this.live.has(k) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  }

  async repair(model: string): Promise<void> {
    for (const v of this.all().filter((x) => x.model === model)) {
      if ((await this.scan(v)).status === 'done') await this.start(v.model, v.id, true);
    }
  }

  async remove(model: string, variant: string): Promise<void> {
    const v = this.find(model, variant);
    if (!v) return;
    this.pause(model, variant);
    await this.stopped(key(v));
    const dir = this.dirOf(v);
    let failed = false;
    const drop = async (target: string) => {
      try {
        await fsp.rm(target, { force: true });
      } catch {
        failed = true;
      }
    };
    const own = await this.traces(dir, v.files.map(nameOf));
    for (const f of own.files) await drop(f);
    if (!failed) for (const p of own.empty) await fsp.rmdir(p).catch(() => {});
    this.states.delete(key(v));
    if (!failed) await fsp.rm(this.jobOf(v) + '.begun', { force: true }).catch(() => {});
    if (v.from && !failed) {
      this.unregister(model, variant);
      this.emit('removed', { model, variant });
      this.tell({ ...this.base(v), status: 'missing' });
      return;
    }
    const s = await this.scan(v);
    if (!failed && !VARIANTS.includes(v)) {
      this.unregister(model, variant);
      s.status = 'missing';
      this.emit('removed', { model, variant });
    }
    if (failed) {
      s.status = 'error';
      s.error = 'Some files are still in use. Turn the model off, then try again.';
    }
    this.tell(s);
  }

  private async unpack(l: Live): Promise<void> {
    const v = l.variant;
    const dir = this.dirOf(v);
    const stop = new AbortController();
    const watch = setInterval(() => {
      if (l.stopping || Date.now() - l.heard > SILENT_MS - 3000) stop.abort();
    }, 300);
    const tmp = (f: FileSpec) => path.join(dir, nameOf(f) + '.part');
    try {
      let done = 0;
      for (const f of v.files) {
        const r = await fetch(`${fileUrl(v, f)}.gz`, { signal: stop.signal });
        if (!r.ok || !r.body) throw new Error(`The download failed (${r.status}). Try again.`);
        const raw = Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0], { signal: stop.signal });
        const plain = createGunzip();
        raw.on('error', (e) => plain.destroy(e));
        const hash = createHash('sha256');
        const out = await fsp.open(tmp(f), 'w');
        let got = 0;
        try {
          for await (const d of raw.pipe(plain) as AsyncIterable<Buffer>) {
            got += d.length;
            if (got > f.bytes) break;
            hash.update(d);
            await out.writeFile(d);
            l.heard = Date.now();
            if (l.heard - l.beat > POLL_MS) {
              l.beat = l.heard;
              Object.assign(l.state, { status: 'downloading', done: done + got });
              this.tell(l.state);
            }
          }
        } finally {
          await out.close();
        }
        if (got !== f.bytes || hash.digest('hex') !== f.sha256) throw new Error('The download was damaged. Try again.');
        done += got;
      }
      for (const f of v.files) await fsp.rename(tmp(f), path.join(dir, nameOf(f)));
      const m: Manifest = { repo: v.repo, revision: v.revision, files: v.files.map((f) => ({ file: nameOf(f), bytes: f.bytes, sha256: f.sha256 })) };
      await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(m));
      await this.finish(l, 'done', null);
    } catch (e) {
      for (const f of v.files) await fsp.rm(tmp(f), { force: true }).catch(() => {});
      if (l.stopping) await this.finish(l, 'paused', null);
      else await this.finish(l, 'error', stop.signal.aborted ? STOPPED : e instanceof Error ? e.message : String(e));
    } finally {
      clearInterval(watch);
    }
  }

  async start(model: string, variant: string, recheck = false): Promise<void> {
    const v = this.find(model, variant);
    if (!v || this.live.has(key(v))) return;
    this.states.delete(key(v));
    const s = await this.scan(v);
    if (v.from) {
      this.tell(s);
      return;
    }
    if (this.live.has(key(v))) return;
    if (s.status === 'done' && !recheck) {
      this.tell(s);
      return;
    }
    Object.assign(s, { status: 'checking', speed: 0, error: null, wait: null, room: null });
    const l = this.track(v, s);
    this.tell(s);
    const fail = async (msg: string, room: DlState['room'] = null) => this.finish(l, 'error', msg, room);
    try {
      await fsp.mkdir(this.dirOf(v), { recursive: true });
      const need = Math.max(0, s.total - s.done - (await this.share(v))) + (v.spare ?? 0);
      const st = await fsp.statfs(this.dirOf(v));
      const free = Number(st.bavail) * Number(st.bsize);
      if (free < need + 1e9) {
        await fail(`Not enough disk space. This needs ${((need + 1e9) / 1e9).toFixed(1)} GB free and the drive has ${(free / 1e9).toFixed(1)} GB.`, { need: need + 1e9, free });
        await fsp.rmdir(this.dirOf(v)).catch(() => {});
        await fsp.rmdir(path.dirname(this.dirOf(v))).catch(() => {});
        return;
      }
      if (v.files.some((f) => f.gz)) {
        await this.unpack(l);
        return;
      }
      await fsp.mkdir(this.paths.home(), { recursive: true });
      this.clear(v);
      const job = { model: v.model, variant: v.id, dir: this.dirOf(v), repo: v.repo, revision: v.revision, after: v.after ?? '', app: this.paths.app(), recheck, files: v.files.map((f) => ({ name: nameOf(f), url: fileUrl(v, f), bytes: f.bytes, sha256: f.sha256 })) };
      await fsp.writeFile(this.jobOf(v) + '.new', JSON.stringify(job, null, 1));
      await fsp.rename(this.jobOf(v) + '.new', this.jobOf(v));
      await fsp.writeFile(this.jobOf(v) + '.begun', '');
      if (l.stopping) {
        await this.finish(l, 'paused', null);
        return;
      }
      this.launch(l);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      const denied = err.syscall === 'mkdir' || err.syscall === 'statfs' || err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'UNKNOWN';
      await fail(denied ? `LocalMaxxer could not write to ${path.dirname(this.dirOf(v))}. Choose another model folder in Settings, then try again.` : err.message || String(e));
    }
  }
}

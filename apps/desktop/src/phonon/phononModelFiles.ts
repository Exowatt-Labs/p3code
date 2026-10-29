// Exowatt: the Phonon-2 files dictation needs at runtime, pinned to one
// revision of FermionResearch/Phonon-2-CoreML. Hashes and sizes come from that
// revision's SHA256SUMS; the tarball, Python runner and CI clips are skipped.
// Bump the revision together with native/phonon-helper (see its README).

export const PHONON_MODEL_REPO = "FermionResearch/Phonon-2-CoreML";
export const PHONON_MODEL_REVISION = "48af304c8db8bcc25307c206c199612f48479954";

/** The Core ML package; the helper compiles it to Phonon-2.mlmodelc beside it. */
export const PHONON_MODEL_PACKAGE = "Phonon-2.mlpackage";

export interface PhononModelFile {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export const PHONON_MODEL_FILES: readonly PhononModelFile[] = [
  {
    path: "manifest.json",
    sha256: "ab3fb5dfd3fc07b1d8a24379d04418f458d0443ba6359d3a5ab2f098a7d64089",
    sizeBytes: 1_428,
  },
  {
    path: "decoder.bin",
    sha256: "36fa7202dda85c603af60d930ab88d7e9f0d2a619490aff46f5384db924cfa70",
    sizeBytes: 13_301_279,
  },
  {
    path: "Phonon-2.mlpackage/Manifest.json",
    sha256: "6ebc9309aea0e16bda9c7558521fef6307fac0afba9a5b4959fea45ed7cd0429",
    sizeBytes: 617,
  },
  {
    path: "Phonon-2.mlpackage/Data/com.apple.CoreML/model.mlmodel",
    sha256: "4f6790ec94fe4429b10397c013563d0a51119953ff6d3da466bbcb23a25dee2a",
    sizeBytes: 2_500_482,
  },
  {
    path: "Phonon-2.mlpackage/Data/com.apple.CoreML/weights/weight.bin",
    sha256: "93aa991318a00ed492fdbb724e7bca4e6a69c6cf671ab4f14a14ef6101e7648b",
    sizeBytes: 329_186_560,
  },
  // Attribution travels with the CC-BY-4.0 weights.
  {
    path: "NOTICE",
    sha256: "b468a23a1ce2c5181ea4050432bb68713a6468ce2e452927228d24f3d56226be",
    sizeBytes: 3_084,
  },
  {
    path: "LICENSE-WEIGHTS-CC-BY-4.0.txt",
    sha256: "9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411",
    sizeBytes: 18_657,
  },
];

export const PHONON_MODEL_TOTAL_BYTES = PHONON_MODEL_FILES.reduce(
  (total, file) => total + file.sizeBytes,
  0,
);

export function phononModelFileUrl(
  file: PhononModelFile,
  baseUrl = `https://huggingface.co/${PHONON_MODEL_REPO}/resolve/${PHONON_MODEL_REVISION}`,
): string {
  return `${baseUrl}/${file.path.split("/").map(encodeURIComponent).join("/")}`;
}

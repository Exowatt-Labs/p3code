# p3-phonon-helper

P3 Code's on-device dictation helper for macOS 15+ on Apple silicon. It loads
[Phonon-2](https://huggingface.co/FermionResearch/Phonon-2-CoreML) (a Parakeet
TDT 0.6B v3 derivative for the Apple Neural Engine) once and serves
line-delimited JSON over stdio; the protocol is documented at the top of
`Sources/p3-phonon-helper/main.swift`. The desktop main process owns it
(`apps/desktop/src/exowatt/phonon/`), and the model itself is downloaded on
demand, never bundled. See `docs/internals/voice-input.md`.

Build: `swift build -c release --arch arm64` (the desktop artifact build does
this on mac and stages the binary under `Contents/Resources/phonon-helper/`).

## Vendored upstream

`Sources/PhononCoreML/`, `Binaries/PhononTDT.xcframework/`, `LICENSE` and
`NOTICE` are copied unchanged from phonon-coreml **1.1.2**, unpacked from
`phonon-coreml-src.tgz` in the model repository at revision
`48af304c8db8bcc25307c206c199612f48479954`:

| File                    | SHA-256                                                            |
| ----------------------- | ------------------------------------------------------------------ |
| `phonon-coreml-src.tgz` | `633e97ca8d0c54b323ade42a3001feb507c4278c7cafe899d92ab30b9fde18ff` |

Not vendored: the upstream CLI, example, tests and Python runner. Upstream's
`Package.swift` is replaced by ours, which adds the `p3-phonon-helper` target.

`PhononTDT.xcframework` is upstream's **prebuilt static library** (the greedy
TDT decoder loop in C, Apache-2.0); its source is not published in the
package. It is linked statically into the helper.

## Licences

- Code (PhononCoreML, PhononTDT, this helper): Apache License 2.0, see
  `LICENSE` and `NOTICE`.
- Model weights (downloaded at runtime, not in this repository): CC-BY-4.0,
  derived from NVIDIA's `nvidia/parakeet-tdt-0.6b-v3`. Attribution ships in
  the app's third-party notices (`third-party-licenses.config.json`).

## Updating

Download the new `phonon-coreml-src.tgz` from the model repository, check its
SHA-256 against that revision's `SHA256SUMS`, replace the vendored files, and
update the revision and file hashes pinned in
`apps/desktop/src/exowatt/phonon/phononModelFiles.ts` together.

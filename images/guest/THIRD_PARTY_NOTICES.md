# AXV guest distribution

AXV's guest service source is MIT licensed (`LICENSE`). `build-info.json` binds these materials to the exact guest executable, image target, Go toolchain and linked modules. Its VCS settings are retained as recorded.

`licenses/manifest.json` inventories only that executable's Go toolchain and linked Go modules. `licenses/` retains their original license, copyright, patent and notice files. It does not include the desktop's JavaScript dependencies or relicense upstream software as MIT.

`os-packages.tsv` records the image's dpkg package database, including package state, binary/source package names, versions and architecture; `os-release` records its OS identity. The `os-distribution/` directory retains these additional OS materials:

| File | Meaning |
| --- | --- |
| `apt-sources.json` | Original source configuration text, paths, byte counts and digests; credential-bearing sources are rejected, and authentication/proxy configuration and private keys are excluded |
| `apt-indexes.json` | Installation-time APT index paths, byte counts and digests, recorded before package-list cleanup |
| `notices.json`, `notices/` | Original OS copyright, license and notice files and common-license texts, with original paths and retained-file digests |
| `source-review.json` | Exact source package names, versions and related binary packages |
| `SHA256SUMS` | Checksums of the retained OS materials |

Ubuntu package copyright and license files also remain in the image under `/usr/share/doc`. The collector retains standard copyright, license and notice filenames. The source inventory identifies the exact versions for collecting additional notices and corresponding source.

Keep this directory with the image bundle. The [Guest release procedure](https://github.com/cofy-x/axv/blob/main/docs/releasing.md#review-and-publish-the-guest) covers source companions and native acceptance.

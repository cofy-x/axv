# AXV guest distribution

AXV's guest service source is MIT licensed (`LICENSE`). `build-info.json` binds this image to the exact `axv-guest` executable, image target, Go toolchain, and linked modules.

`os-packages.tsv` records the installed dpkg package inventory (status, binary/source names, versions, and architecture), and `os-release` records the OS identity. Upstream Ubuntu package copyright and license files remain under `/usr/share/doc` inside the image.

Keep this directory with the image bundle; see [docs/releasing.md](https://github.com/cofy-x/axv/blob/main/docs/releasing.md) for release verification and native acceptance.

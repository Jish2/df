# Formatting

**Use `make fmt`, not a globally installed `nixfmt`.**

The Nix formatter comes from `nixpkgs` in the shared `flake.lock`, through
`formatter.aarch64-darwin` and `formatter.x86_64-linux`. `nix fmt` and
`make fmt` therefore use the same exact version on work, personal, mini, pc,
devspace, and robox. At the current lock revision, that is **nixfmt 1.5.0**.

```sh
make fmt        # format *.nix files with the locked nixfmt
make fmt-check  # assert every Nix config file matches its output
```

The check uses the same lockfile-pinned package when checkouts share the same
`flake.lock`. It is a `make fmt-check` gate rather than an async CI job. A
clone that changes its `flake.lock` changes the formatter with it: run
`make fmt` after running `nix flake update`, then apply that formatting as a
separate style commit.

No pre-commit hook or system-installed `nixfmt` is authoritative. Do not mix
alejandra, system `nixfmt`, and `nix fmt` in the same change; editors must be
configured to invoke `make fmt` (or `nix fmt -- file.nix`) in this checkout,
not use their own bundled formatter.

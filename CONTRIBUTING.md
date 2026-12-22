# Contributing to Dom Snap X

English · [简体中文](./CONTRIBUTING.zh-CN.md)

Contributions are welcome. Please keep changes focused and consistent with the existing code and documentation.

## Reporting Issues

- Search existing issues before opening a new one.
- Use the issue templates for bug reports and feature requests.
- Report security vulnerabilities privately as described in [SECURITY.md](./SECURITY.md).
- Community participation is covered by [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).

## Development

Requirements: Node.js 22 or newer, npm, and Chrome or Edge for the browser test suites.

```bash
git clone https://github.com/jscodev/dom-snap-x.git
cd dom-snap-x
npm install
npm test
npm run build
```

The browser suites launch a local Chrome or Edge installation. If it is not found automatically, set `DOM_SNAP_X_CHROME` (or `CHROME_PATH`) to the browser executable. On a Linux machine without a display, run the tests under `xvfb-run`.

## Pull Requests

- Keep each pull request focused on one change.
- Add or update tests for behavior changes.
- Update `README.md` and `README.zh-CN.md` together when user-facing behavior changes.
- Update both `CHANGELOG.md` and `CHANGELOG.zh-CN.md` for user-facing changes.
- Write commit messages in English.
- Leave version bumps, tags, and publishing to the maintainer.

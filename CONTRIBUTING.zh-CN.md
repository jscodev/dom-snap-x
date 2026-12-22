# 参与贡献 Dom Snap X

[English](./CONTRIBUTING.md) · 简体中文

欢迎参与贡献。请保持改动聚焦，并与现有代码和文档保持一致。

## 报告问题

- 提交新 issue 前先搜索已有 issue。
- 报告缺陷和功能请求时使用对应的 issue 模板。
- 安全漏洞请按 [SECURITY.md](./SECURITY.md) 中的说明私下报告。
- 社区参与适用 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。

## 开发

环境要求：Node.js 22 或更新版本、npm，以及用于浏览器测试套件的 Chrome 或 Edge。

```bash
git clone https://github.com/jscodev/dom-snap-x.git
cd dom-snap-x
npm install
npm test
npm run build
```

浏览器测试套件会启动本地的 Chrome 或 Edge。如果未能自动找到浏览器，请将 `DOM_SNAP_X_CHROME`（或 `CHROME_PATH`）设置为浏览器可执行文件路径。在没有显示环境的 Linux 机器上，请通过 `xvfb-run` 运行测试。

## 拉取请求

- 每个拉取请求只聚焦一项改动。
- 行为变化需要新增或更新测试。
- 面向用户的行为变化请同时更新 `README.md` 与 `README.zh-CN.md`。
- 面向用户的改动请同时更新 `CHANGELOG.md` 与 `CHANGELOG.zh-CN.md`。
- 提交信息使用英文书写。
- 版本号升级、打标签与发布由维护者负责。

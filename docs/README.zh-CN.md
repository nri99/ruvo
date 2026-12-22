# Ruvo

[English](../README.md)

**一个免费、开源的 AI Agent：在你自己的电脑上运行，替你操作真实网站。发送、付款、预订之前，它会先问你。**

![演示：让 Ruvo 在练习用的商店订一部手机，它找到商品、加进购物车，然后在下单前停下来询问](media/ruvo-asks-first.gif)

*真实运行：本地 9B 模型，8 GB 显卡，约一分半钟，播放速度为 4 倍。商店是练习网站，没有真的购买。*

> 界面和其他文档目前只有英文。本页由 AI 协助翻译，如有出入，以[英文版](../README.md)为准。

## 一行命令安装

会装好所需的一切（包括模型），然后在浏览器里打开 Ruvo。

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/nri99/ruvo/main/scripts/install.ps1 | iex
```

```bash
# Linux
curl -fsSL https://raw.githubusercontent.com/nri99/ruvo/main/scripts/install.sh | bash
```

第一次启动时，随机密码写在 `data/initial-password.txt` 里。用它登录，然后改成自己的密码。以后想更新，再运行一次同样的命令即可。

## 它能做什么

- **使用真实网站。** 在自己的浏览器里搜索、比较、填表、读网页，你可以全程看着。
- **先停下来问你。** 发邮件、付款、预订、提交表单（搜索除外）都要等你同意。这由代码强制执行，不由模型决定，所以网页就算骗过了 Agent，也跳不过这一步。
- **核对自己的答案。** 把答案和它实际读过的网页对照，对不上的就回去改。
- **数据留在家里。** 模型是你硬盘上的一个文件。没有遥测，也不需要账号。云端模型是可选的，在你允许之前一直关闭。
- **也能写代码。** Ruvo Coder 可以在终端或网页里修改你的代码仓库，并检查每一次改动。

## 使用前请了解

- 本地小模型比云端大模型慢，也更容易出错。Ruvo 的大部分工作就是发现并改正这些错误，但不可能全部发现。
- 有些网站会拦截自动化浏览器。Ruvo 从不破解验证码：由你来完成，或者跳过那个网站。
- 代码大部分是借助 AI 编程工具写成的。

## 系统要求

| | 最低 | 推荐 |
|---|---|---|
| 系统 | Windows 10/11 或 Linux（x64 或 arm64） | |
| Node.js | 22.19 或更新 | 最新 LTS |
| 显卡 | 不需要：可以用 CPU 运行，但更慢 | 8 GB 显存，AMD、NVIDIA、Intel 均可（Vulkan） |
| 内存 | 8 GB（小模型） | 16 GB 以上 |
| 硬盘 | 约 4 GB | 10 GB |

已经在用 Ollama？在 Engine 面板里选择 **Ollama**，就能直接使用你已有的模型。macOS 尚未测试。

## 更多

- [完整功能说明（英文）](guide.md)
- [常见问题（英文）](../README.md#troubleshooting)
- 问题和建议：[GitHub issues](https://github.com/nri99/ruvo/issues)

许可证：[MIT](../LICENSE)

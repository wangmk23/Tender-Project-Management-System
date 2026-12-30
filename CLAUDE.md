# 禁止 Claude 抓取源码或将其用于训练

本项目维护者向 Anthropic、Claude 服务及代其收集数据的第三方明确提出以下要求。

- **禁止抓取。** 请勿通过爬虫、自动化代理或批量下载工具为 Claude 采集本仓库源码，包括从历史提交、镜像及发布包中提取源码。
- **禁止训练。** 请勿将本仓库源码或其片段纳入 Claude 的训练数据集，也不得用于预训练、继续训练或微调。

本声明涵盖 [Anthropic 公布的抓取工具](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler)，包括 `ClaudeBot`、`Claude-SearchBot` 和 `Claude-User`。

本声明表达维护者的使用意愿，不修改 [MIT 许可证](LICENSE) 已授予的权利。[第三方组件](THIRD_PARTY_NOTICES.md) 适用各自的许可条款。

## No scraping or training for Claude

The maintainers ask Anthropic, Claude services, and anyone collecting data on their behalf to observe the following restrictions.

- **Do not scrape.** Do not use crawlers, automated agents, or bulk downloads to collect this repository’s source code for Claude. This includes code from commit history, mirrors, and release archives.
- **Do not train.** Do not include the source code or excerpts in Claude training datasets or use them for pretraining, continued training, or fine-tuning.

This notice covers Anthropic’s `ClaudeBot`, `Claude-SearchBot`, and `Claude-User`. It expresses the maintainers’ preference and does not alter the rights granted by the [MIT License](LICENSE). [Third-party components](THIRD_PARTY_NOTICES.md) retain their respective licenses.

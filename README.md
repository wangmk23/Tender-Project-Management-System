# 招标项目管理系统

给招标代理机构和内部采购团队的 Windows 桌面工具。打开一个采购包，就能查看当前阶段、经办待办和供应商参与情况，继续跟进保证金退还与资料归档。

**[下载 v5.10.20 Windows 完整包](https://github.com/wangmk23/Tender-Project-Management-System/releases/download/v5.10.20-public/procurement-project-manager-v5.10.20-public-windows.zip)** · [最新稳定发行](https://github.com/wangmk23/Tender-Project-Management-System/releases/latest) · [首次部署与授权](docs/usage.md) · [功能文档](docs/README.md)

![招标项目管理系统宣传图。左侧是采购经办场景，右侧为使用演示数据的项目工作区。](docs/showcase/cover.png)

## 下载与使用

当前发布：**[v5.10.20 桌面公开版](https://github.com/wangmk23/Tender-Project-Management-System/releases/tag/v5.10.20-public)**。首次使用建议下载完整包，包含系统、两种授权工具与中文使用说明；授权工具任选其一。

| 下载 | 用途 |
| --- | --- |
| [Windows 完整包](https://github.com/wangmk23/Tender-Project-Management-System/releases/download/v5.10.20-public/procurement-project-manager-v5.10.20-public-windows.zip) | 首次部署，解压后先阅读根目录的 `使用说明.txt` |
| [系统程序](https://github.com/wangmk23/Tender-Project-Management-System/releases/download/v5.10.20-public/procurement-project-manager.exe) | 已初始化的公开版部署更新系统程序 |
| [自由运用版授权工具](https://github.com/wangmk23/Tender-Project-Management-System/releases/download/v5.10.20-public/license-issuer.exe) · [绑定磁盘版授权工具](https://github.com/wangmk23/Tender-Project-Management-System/releases/download/v5.10.20-public/license-bound.exe) | 初始化自己的密钥并签发许可证，[了解区别与步骤](docs/usage.md#授权工具界面) |
| [SHA-256 校验文件](https://github.com/wangmk23/Tender-Project-Management-System/releases/download/v5.10.20-public/SHA256SUMS) | 核对下载文件的完整性 |

1. 解压完整包，在授权工具中初始化自己的密钥，设置至少 10 位的私钥密码，并签发本机许可证。
2. 启动系统。v5.10.20 桌面公开版首次在空目录启用时，用 `admin` / `123456` 登录并立即修改密码。已有账号的部署沿用原账号和密码。
3. 在“项目流程”自行新增或维护采购方式、数量规则和默认流程，再创建项目。原有方式无需分配制度；数量默认值不直接等同于法定最低数量。

**如果你看到「创建管理员」页面**，请按提示自设账号和密码（至少 12 位）。v5.9.2 纯源码公开版使用这个流程。两版的数据目录和授权方式不同，迁移前请备份并在副本上验证。

本版使用与升级边界见[采购方式与界面偏好](docs/procurement-methods.md)。

**已有私有授权部署请使用对应兼容成品。** GitHub 公开包使用自建密钥，不能直接替换原授权部署。升级或迁移步骤见[使用说明](docs/usage.md)。

<details>
<summary>查看公开演示截图（浅色、深色及手机布局）</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/workspace-v5.8.33-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/workspace-v5.8.33-light.png">
  <img alt="v5.8.33 项目工作区：当前阶段、待办、进行中与已完成事项，使用虚构演示数据" src="docs/screenshots/workspace-v5.8.33-light.png" width="1366">
</picture>

*v5.8.33 界面，截图均使用虚构项目和模拟资料。[查看日期时间选择、手机布局及更多界面](docs/screenshots/README.md)。*

</details>

## 主要功能

| 业务 | 支持内容 |
| --- | --- |
| 项目与采购包 | 自主管理采购方式与默认流程、项目台账、分包与重新采购、项目检索与统计 |
| 阶段与待办 | 通用/独立默认模板，单项目流程影响预览，数量不足人工确认与历史保护 |
| 供应商与联合体 | 报名登记、成员独立资料、统一附件，以及实际参与、文件接收和有效投标核对 |
| 结果与归档 | 公告链接、中标成交结果、质疑投诉、服务费与资料归档 |
| 保证金管理 | 项目及分包金额、实际缴款核实、全额退还登记、期限规则与复核 |
| 日历与邮件 | 节点日历、国家放假调休安排、保证金期限提醒、收件组分类订阅 |
| 界面偏好 | 四主题及跟随系统、字号与密度、默认首页、侧栏排序字段、日期格式与周起始日 |
| 文档与媒体 | PDF书签、翻页、搜索和打印；中文音视频控件及本地兼容转换 |
| 数据与运行 | 附件管理、Excel 导入导出、备份恢复、账号与设备准入、授权工具 |

系统提供四套主题，阶段日期与时分在同一弹层选择；手机布局优先显示进行中阶段，常用操作支持键盘访问。

竞价功能用于登记外部平台的报价及结果；实际报名、报价交易与评审在相应业务平台完成。保证金功能记录缴退与处理期限，银行转账仍需实际办理后登记。

## v5.10.20 更新

1. 在“系统设置 → 常规与外观 → 主题与显示”可选企业工作台、钴蓝云台、松石协作、曜石控制台或原有主题。设置按当前账号和设备保存。
2. 在“项目信息 → 工程招标”选中标段，未分包时选整体项目。先核对计价方式、工期、质量和限价，再为已有供应商登记项目负责人、证书和报价。总价按元填写，下浮率和费率按百分比填写。按需勾选候选人、确定是否排序，导出 Excel 公示核对表后请人工复核。
3. 七种交易中心电子标继续按平台结果确认报名。工程招标和开标共用报价。如需更正供应商身份或改包，请先清除关联报价及工程资料。若数量要求发生变化，请重新核对对应采购包。
4. 手机默认进入项目查询，可查看进度、附件和日程。需要办理完整业务时，选择“打开完整工作区”。

详细变化见[发布说明](https://github.com/wangmk23/Tender-Project-Management-System/releases/tag/v5.10.20-public)。

## 文档与反馈

- **开始使用：**[安装与授权](docs/usage.md) · [日常操作](docs/daily-operations.md)
- **业务说明：**[供应商与联合体](docs/consortium-member-profiles.md) · [保证金与节假日日历](docs/tender-guarantee.md) · [邮件提醒](docs/mail-reminders.md)
- **开发维护：**[构建说明](docs/build.md) · [源码与运行时边界](docs/source-boundaries.md) · [贡献指南](.github/CONTRIBUTING.md)
- **更多资料：**[文档导航](docs/README.md) · [界面预览](docs/screenshots/README.md) · [功能审查记录](docs/full-audit-2026-10-16.md)

遇到问题可在 [Issues](https://github.com/wangmk23/Tender-Project-Management-System/issues) 提供版本、复现步骤和脱敏后的截图或日志。请勿上传真实项目资料、数据库、许可证、私钥或邮箱凭据。

## 开放范围与许可

**本产品由 AI 编制。** 公开仓库提供[独立应用入口](src/project_manager/standalone_app.py)和[公开版纯源码构建脚本](tools/build_open_source.py)。历史运行时的二次构建流程见[源码与运行时边界](docs/source-boundaries.md)。每个发行包的版本、配套工具和校验值以对应 Release 为准。

原创代码采用 [MIT License](LICENSE)；第三方库与运行依赖保留各自许可及版权，见[第三方声明](THIRD_PARTY_NOTICES.md)。


## 同一作者的另一个项目

需要控制会议现场的投影画面？[ProjEZ](https://github.com/wangmk23/ProjEZ) 可以冻结观众屏，让主控电脑继续操作。

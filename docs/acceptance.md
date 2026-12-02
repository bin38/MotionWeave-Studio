# 功能验收

验收原则是优先通过统一工作台完成真实操作，同时保留独立原生源。原生 Studio 的启动测试不替代其所有功能测试，模拟供应商也不算真实付费模型运行。

| 工作流 | 实际检查 | 可复验的入口 |
|---|---|---|
| 参考目录到分镜 | 从 286 个有结构化阶段的参考取镜头说明与时长；真实模板测试保留原时间轴，整次转换可撤销 | `test/template-board.test.mjs` |
| 分镜到剪辑 | 排列分镜卡，组装两段素材与文字，分割、修剪和音画移动后撤销 | `npm run check:creative`、`npm run check:editor` |
| 画幅与时间 | 从 24 fps 工程改为 60 fps，复核媒体入点、时长、关键帧、标记、分镜和入出点；旧版历史可用 | `test/settings.test.mjs`、`test/portable-workspace.test.mjs` |
| 媒体与声音 | 实际读取源画面、波形、直方图及色度矢量；检测镜头变化、停顿并把结果设为标记；素材处理以像素、声谱和时间码核对 | `npm run check:media-ui`、`test/media-lab.test.mjs` |
| 文字与动效 | 位置、缩放、旋转、透明度插值，分割后保留局部相位；描边和阴影用实际输出画面检验 | `test/board-keyframes.test.mjs`、`test/title-style.test.mjs`、`test/native.test.mjs` |
| 独立原生工作区 | OpenFilm 与 OpenMotion 浏览器 Studio 实际加载各自的镜头和时间轴，支持内嵌与独立窗口；Editroom 可编辑子集实际回流 | `scripts/check-editor.mjs` 的原生集成开关、`test/room-import.test.mjs` |
| 镜头源码 | 按文件哈希保存、并发冲突、可恢复历史。实际 Codex 只对指定镜头返回修改草稿；确认后渲染修改版，保留相应原生源码 | `test/source-edits.test.mjs`、`test/portable-workspace.test.mjs` |
| 完整工程往返 | 素材和托管源码的校验、跨工程重新分配 ID、绑定关系、默认不执行恢复的代码；账号资料与 Skills 不随包传播 | `test/portable-workspace.test.mjs`、`scripts/check-creative.mjs` |
| 三后端与外部交付 | 三个后端真实导出。检查其他格式的媒体、XML/草稿引用以及可编辑文字、标记或曲线；标记与高级属性的表达因目标格式而异 | `test/engines.test.mjs`、`test/native.test.mjs` |
| 模型与外部服务 | 实机独立 OpenMotion 返回图像、视频及音频模型。提交幂等、取消、完成结果归属及文件校验用本机模拟服务验收；没有使用真实付费凭证 | `test/generation.test.mjs` |

**仍需单独验收：** 真实供应商的账户、额度及作品生成；各外部 NLE 及版本的实际打开结果；OpenFilm 发布版桌面专属工作流；复杂任意原生工程逐属性双向编辑。完整可编辑源、渲染结果回流和主时间轴可编辑字段是不同的交付能力。逐项入口请看[固定版本的上游盘点](upstream-coverage.md)。

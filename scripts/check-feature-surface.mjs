// Inventory the public tool declarations at the three pinned commits. Grouping
// describes delivery paths; it is deliberately not a percentage of product parity.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url)),
  read = (f) => fs.readFile(path.join(root, f), 'utf8');
const er = 'upstream/Editroom/Editroom/MCP/MCPTools.swift',
  om = 'upstream/OpenMotion/mcp-tools.ts';
const sources = {
  Editroom: [...new Set([...(await read(er)).matchAll(/\btool\("([a-z_]+)"/g)].map((m) => m[1]))],
  OpenMotion: [
    ...new Set([...(await read(om)).matchAll(/name:\s*'openmotion_([a-z_]+)'/g)].map((m) => m[1])),
  ],
  OpenFilm: (await fs.readdir(path.join(root, 'upstream/OpenFilm/plugins'), { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name),
};
const groups = {
  Editroom: [
    [
      '统一工作台已有对应操作',
      'get_project list_media import_media add_clip add_title move_clip trim_clip split_clip duplicate_clip set_sequence playback history save_project export export_status',
      '按帧编辑、工程保存、历史和输出。统一工作台与上游的命令协议不同。',
    ],
    [
      '部分统一',
      'delete_clips add_track set_captions set_audio set_transform set_title_style set_marker delete_markers set_in_out',
      '可波纹删除、用 V1–V8/A1–A4、导入时码字幕、设置片段音量/静音/平移/缩放、设标记和区间。完整上游选项仍在原生。',
    ],
    [
      '部分统一',
      'analyze_media get_transcript look_at_media note_media get_frame search_media',
      '已有聊天参考、抽帧、离线转写和资料架。上游精彩点搜索、项目级素材笔记和索引未逐项等价。',
    ],
    [
      '统一处理器及原生进阶',
      'set_speed set_speed_ramp set_grade list_looks set_transition set_effects freeze_frame reverse_clip detach_audio set_track add_solid set_solid_color',
      '主界面的素材处理器提供固定和曲线变速、调色/LUT、转场、定格、倒放、拆出音频及多种效果，原文件保留。内置滤镜列表、纯色片及任意原生工程参数需分别核对；可打开原生副本。',
    ],
    [
      '原生或需要外部资源',
      'auto_edit download_media',
      '自动剪辑取决于素材分析和本机模型；外部下载取决于实际来源。未对每种素材/服务重复验收。',
    ],
  ],
  OpenMotion: [
    [
      '统一工作台有相应路径',
      'get_session append_message create_session get_project open_preview import_asset inspect_project request_export get_export verify_export',
      '对话、隔离工程、参考附件和媒体、三个后端与导出回执。与上游 MCP 的参数协议不同。',
    ],
    [
      '原生工作区和模板选择',
      'create_artifact open_artifact list_templates get_template apply_template',
      '可搜索目录，只有实际带可用原生工程的条目才能派生。参考和组件不算可直接出片的模板。',
    ],
    [
      '项目级原生模型网关；账号条件',
      'get_capabilities list_models configure_provider set_model_route register_model generate_asset get_generation list_generations cancel_generation',
      '使用独立原生工作区的模型目录、任务和凭证。真实供应商生成依赖使用者的账号、额度和可用模型。',
    ],
    [
      '上游接口，未等价迁入统一对话',
      'get_workflow read_file write_files compare_video',
      '统一界面支持读取、修改、AI 拟稿和恢复已存在的托管 HTML 镜头。上游全部工作流说明、任意源码写入及视频对勘协议尚未逐项迁入。',
    ],
  ],
  OpenFilm: [
    [
      '核心工程与编辑',
      'film cut media',
      '可导出 OpenFilm 原生工程和启动隔离的官方浏览器 Studio；统一时间轴、素材和可编辑动效另有独立实现。',
    ],
    [
      '上游扩展编辑器',
      'canvas',
      '统一分镜画布可以组片，调色有可执行效果和四种源帧示波。桌面专属 Canvas、Color、Screening 的全部行为尚未逐项等价；启动浏览器 Studio 不等于验收完整桌面壳。',
    ],
    [
      '第三方连接；未做真实账号验收',
      'adobe azure brave browser canva cartesia dashscope doubao dropbox elevenlabs fal frameio google groq inworld keenable mimo notion openai openrouter pexels pixabay tavily vimeo volcengine',
      '保留固定上游源码和各自许可。统一工作台不会自动启用插件、读取全局凭证或把其 Skills 注入项目。',
    ],
  ],
};
let doc =
  '# 上游功能与交付路径\n\n按固定子模块的公开 MCP 声明和 OpenFilm 插件目录盘点。目录覆盖、原生编辑器可打开与逐功能验收是三种不同的记录。此表不是所有 GUI 菜单的清单，也不作为百分比完成度。\n';
for (const [name, entries] of Object.entries(sources)) {
  const groupsFor = groups[name],
    catalog = groupsFor.flatMap(([, ids]) => ids.split(' '));
  const missing = entries.filter((x) => !catalog.includes(x)),
    extra = catalog.filter((x) => !entries.includes(x));
  if (missing.length || extra.length || new Set(catalog).size !== catalog.length)
    throw Error(name + ' 盘点需要更新：' + JSON.stringify({ missing, extra }));
  doc +=
    '\n## ' +
    name +
    '（' +
    entries.length +
    (name === 'OpenFilm' ? ' 个插件目录' : ' 个工具') +
    '）\n\n| 交付路径 | 上游入口 | 目前边界 |\n|---|---|---|\n';
  for (const [state, ids, note] of groupsFor)
    doc +=
      '| ' +
      state +
      ' | ' +
      ids
        .split(' ')
        .map((id) => '`' + (name === 'OpenMotion' ? 'openmotion_' : '') + id + '`')
        .join('、') +
      ' | ' +
      note +
      ' |\n';
}
doc +=
  '\n## 尚不能作为全量完成验收的项目\n\n- 曲线变速、LUT、局部模糊、几何遮罩及转场可在统一素材处理器运行，但高级原生特效和任意镜头 JavaScript 仍不能全部无损反向映射为主时间轴参数。\n- OpenFilm 桌面专属工作流、社区和每个第三方插件还需要各自的集成及验收。供应商账号与付费媒体任务需要使用者明确配置。\n- 单独启用的本工程 Skills 与原生编辑器的私有运行目录分开，没有复用全局 Skills。\n\n参考入口：[Editroom MCP](https://github.com/bin38/Editroom-zh-Hans/blob/fa9e6555f5aee09469f301b8399b07244c342380/Editroom/MCP/MCPTools.swift) · [OpenMotion MCP](https://github.com/nexu-io/openmotion/blob/64fab318d42d089e55f5485c98f388710daf22df/mcp-tools.ts) · [OpenFilm 插件源码](https://github.com/openfilm/openfilm/tree/v0.5.2/plugins)\n';
const target = path.join(root, 'docs', 'upstream-coverage.md');
if (process.argv.includes('--write')) await fs.writeFile(target, doc);
else if ((await fs.readFile(target, 'utf8')) !== doc) throw Error('请重新生成上游功能盘点。');
console.log(
  Object.entries(sources)
    .map(([n, entries]) => n + ' ' + entries.length)
    .join(' · ')
);

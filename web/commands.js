const $ = (id) => document.getElementById(id);
const searchKey = (value) => value.toLocaleLowerCase().replace(/[\s·/]/g, '');
const click = (id) => $(id).click();
const focus = (id) => $(id).focus();
function setOption(id, value) {
  const el = $(id);
  el.value = value;
  el.dispatchEvent(new Event('change'));
}
function commandList(api) {
  const p = api.getProject(),
    clip = api.selectedClip(),
    asset = p?.assets.find((a) => a.id === clip?.assetId);
  const needsProject = !p ? '请先打开工程。' : '',
    needsClip = !clip ? '请先选择一个时间轴片段。' : needsProject;
  const trackLock = clip && p.trackStates?.[clip.track]?.locked ? '所选轨道已锁定。' : '';
  const needsTitle = needsClip || (asset ? '请选择标题或动效片段。' : trackLock);
  const needsMedia = needsClip || (!asset ? '请选择素材片段。' : trackLock);
  const needsPicture = needsMedia || (asset?.kind === 'audio' ? '请选择视频或图片片段。' : '');
  const needsAudio = needsMedia || (asset?.kind === 'image' ? '请选择音频或含声视频片段。' : '');
  const needsVideo = needsMedia || (asset?.kind !== 'video' ? '请选择视频片段。' : '');
  const items = [];
  function add(group, label, aliases, run, reason = needsProject, shortcut = '') {
    items.push({ group, label, aliases, run, reason, shortcut });
  }
  function inspector(action) {
    api.selectClip(clip.id, false);
    action();
  }
  function process(operation, analysis) {
    inspector(() => {
      click('process-open');
      if (operation) setOption('process-operation', operation);
      if (analysis) {
        $('analysis-tools').open = true;
        focus('analyze-' + analysis);
      } else focus('process-operation');
    });
  }
  add('创作', '打开分镜画布', '镜头卡 故事板 storyboard 排序 组片', () => click('board-open'));
  add('创作', '进入工程对话', '聊天 助手 Codex CLI 配音 对话式剪辑', () => {
    api.tab('assistant', 'chat');
    focus('chat-input');
  });
  add('创作', '浏览动效模板和作品参考', '模板库 OpenMotion 搜索', () => {
    api.tab('tools', 'native');
    click('wb-templates');
  });
  add(
    '时间轴',
    '在播放头分割',
    '切割 拆分 刀片 split',
    () => click('cut-split'),
    needsClip || trackLock || ($('cut-split').disabled ? '请把播放头移进所选片段。' : ''),
    'S'
  );
  add(
    '时间轴',
    '复制片段',
    '重复 复制到轨道末尾',
    () => click('cut-duplicate'),
    needsClip || trackLock,
    '⌘/Ctrl+D'
  );
  add(
    '时间轴',
    '波纹删除片段',
    '删除 收拢 ripple',
    () => click('cut-ripple'),
    needsClip || trackLock,
    'Shift+Delete'
  );
  add(
    '时间轴',
    '闭合片段前的间隙',
    '空隙 间隔 空白',
    () => click('cut-gap'),
    needsClip || trackLock || ($('cut-gap').disabled ? '所选片段前没有空隙。' : ''),
    'G'
  );
  add('时间轴', '管理标记与入出点', '范围 in out 标记 书签 局部导出', () => click('marks-open'));
  add('时间轴', '画幅与帧率', '竖屏 横屏 分辨率 FPS 尺寸 画布比例', () => click('format'));
  add('标题与动效', '添加文字标题', '字幕 文字 标题', () => click('add-title'));
  add('标题与动效', '添加弹字动效', '关键词 弹词 放大', () => click('add-motion'));
  add(
    '标题与动效',
    '编辑关键帧',
    '关键帧 插值 旋转 移动 缩放 曲线',
    () =>
      inspector(() => {
        $('keyframe-box').open = true;
        focus($('key-select').disabled ? 'key-add' : 'key-select');
      }),
    needsTitle
  );
  add(
    '标题与动效',
    '编辑字体、描边与阴影',
    '字体 字重 排版 描边 字影',
    () =>
      inspector(() => {
        $('typography-box').open = true;
        focus('font-family');
      }),
    needsTitle
  );
  add(
    '标题与动效',
    '导入逐字字幕时间表',
    '字幕 高亮 口播 逐字 字幕卡点',
    () => inspector(() => focus('import-captions')),
    needsAudio
  );
  for (const [label, aliases, key, needed] of [
    ['调整画面颜色', '调色 亮度 饱和度 色相 对比度', 'color', needsPicture],
    ['应用 3D LUT', '调色 查找表 cube', 'lut', needsPicture],
    ['局部模糊', '模糊 隐去 局部 马赛克', 'blurRegion', needsPicture],
    ['遮罩与换底', '椭圆遮罩 矩形遮罩 反选', 'shapeMask', needsPicture],
    ['区域投影', '阴影 遮罩 投影', 'dropShadow', needsPicture],
    ['色键抠像', '绿幕 背景 换色', 'chromaKey', needsVideo],
    [
      '曲线变速',
      '速度曲线 speed ramp 变速',
      'speedRamp',
      asset?.kind === 'image' ? '请选择视频或音频。' : needsMedia,
    ],
    ['倒放片段', '反向 回放 reverse', 'reverse', asset?.kind === 'image' ? '请选择视频或音频。' : needsMedia],
    ['提取定格画面', '定格 冻结 帧', 'freeze', needsVideo],
    ['分离声音', '音频 视频 声轨 拆音', 'detachAudio', needsVideo],
    ['调整声音响度', '声音 LUFS 标准化 音频', 'normalize', needsAudio],
    ['音频淡入淡出', '声音 淡入 淡出 混音', 'audioFade', needsAudio],
    ['设置相邻镜头转场', '叠化 擦除 淡黑', 'transition', needsPicture],
  ])
    add('素材处理', label, aliases, () => process(key), needed);
  add(
    '分析',
    '查看当前帧示波器',
    '调色 亮度 波形 直方图 矢量 源画面 专业分析',
    () => process(null, 'scopes'),
    needsPicture
  );
  add('分析', '检测镜头剪点', '镜头切换 场景 检测 边界', () => process(null, 'scenes'), needsVideo);
  add('分析', '检测静音与停顿', '声音 音频 口播 停顿 剪点', () => process(null, 'silence'), needsAudio);
  add('原生工程', '派生或继续编辑 OpenFilm 工程', '原生 Studio 内嵌 工作区 HTML 源码', () =>
    api.showNative('openfilm')
  );
  add(
    '原生工程',
    '派生或继续编辑 OpenMotion 工程',
    '原生 Studio 内嵌 工作区 图片 视频 音乐 配音 生成模型',
    () => api.showNative('openmotion')
  );
  add('原生工程', '派生或继续编辑 Editroom 工程', '原生 macOS 时间轴 room 剪辑', () =>
    api.showNative('editroom')
  );
  add('创作', '管理项目 Skills', '技能 指令 隔离 导入', () => {
    api.tab('assistant', 'skills');
    focus('import-skill');
  });
  for (const [label, aliases, format] of [
    ['备份完整工程包', '恢复 备份 源码 全部 工程 ZIP', 'motionweave'],
    ['导出剪映或 CapCut 工程', '剪映 草稿 CapCut 后期', 'jianying'],
    ['导出 Final Cut 或 DaVinci 工程', 'FCPXML 达芬奇 调色', 'fcpxml'],
    ['导出音频', '声音 配乐 WAV MP3 M4A', 'wav'],
    ['导出字幕包', 'SRT VTT 口播', 'srt'],
  ])
    add(
      '交付',
      label,
      aliases,
      () => {
        click('export-open');
        setOption('export-format', format);
        focus('export-format');
      },
      format === 'srt' && !p?.clips.some((c) => c.anchorId && c.track === 'V2' && c.kind === 'title')
        ? '需有绑定口播的 V2 整行字幕。'
        : needsProject
    );
  return items;
}

export class CommandPalette {
  constructor(api) {
    this.api = api;
    this.items = [];
    this.selected = -1;
    $('commands-open').onclick = () => this.open();
    document.addEventListener('keydown', (e) => {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        !(e.metaKey || e.ctrlKey) ||
        e.key.toLowerCase() !== 'k' ||
        e.altKey
      )
        return;
      if ($('commands-dialog').open) {
        e.preventDefault();
        $('commands-dialog').close();
        return;
      }
      if (document.querySelector('dialog[open]') || api.isBusy() || !api.getProject()) return;
      e.preventDefault();
      this.open();
    });
    $('command-query').oninput = () => this.render();
    $('command-query').onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        $('commands-dialog').close();
        return;
      }
      const count = this.items.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!count) return;
        let idx = this.selected;
        for (let i = 0; i < count; i++) {
          idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
          if (!this.items[idx].reason) {
            this.highlight(idx);
            return;
          }
        }
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        this.invoke(this.selected);
      }
    };
    $('commands-dialog').addEventListener('close', () => {
      $('command-results').replaceChildren();
      $('command-query').value = '';
      this.all = [];
      this.items = [];
    });
  }
  open() {
    if (this.api.isBusy() || !this.api.getProject()) return;
    this.all = commandList(this.api);
    this.projectId = this.api.getProject().id;
    $('command-query').value = '';
    $('commands-dialog').showModal();
    this.render();
    $('command-query').focus();
  }
  render() {
    const q = searchKey($('command-query').value),
      out = $('command-results');
    out.replaceChildren();
    this.items = this.all.filter(
      (c) => !q || searchKey(c.label + ' ' + c.group + ' ' + c.aliases).includes(q)
    );
    this.items.forEach((c, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.id = 'command-' + i;
      row.className = 'command-item';
      row.disabled = !!c.reason;
      row.setAttribute('role', 'option');
      row.tabIndex = -1;
      const words = document.createElement('span'),
        title = document.createElement('strong'),
        detail = document.createElement('small'),
        meta = document.createElement('span');
      title.textContent = c.label;
      detail.textContent = c.reason || c.group;
      meta.textContent = c.shortcut;
      words.append(title, detail);
      row.append(words, meta);
      row.onclick = () => this.invoke(i);
      out.append(row);
    });
    $('command-message').textContent = this.items.length ? '' : '没有找到匹配功能。';
    this.highlight(
      this.items.findIndex((c) => !c.reason),
      false
    );
  }
  highlight(i, scroll = true) {
    this.selected = i;
    const rows = $('command-results').children;
    for (let n = 0; n < rows.length; n++) rows[n].setAttribute('aria-selected', String(n === i));
    if (i < 0) {
      $('command-query').removeAttribute('aria-activedescendant');
      return;
    }
    $('command-query').setAttribute('aria-activedescendant', rows[i].id);
    if (scroll) rows[i].scrollIntoView({ block: 'nearest' });
  }
  async invoke(i) {
    const c = this.items[i];
    if (!c || c.reason || this.api.getProject()?.id !== this.projectId) return;
    $('commands-dialog').close();
    try {
      await c.run();
    } catch (e) {
      this.api.notify(e.message, true);
    }
  }
}

'use strict';
/* 프로파일 목록(사이드바) + 편집 대화상자 + 가져오기/내보내기 */

const Profiles = {
  collapsed: new Set(JSON.parse(localStorage.getItem('collapsedGroups') || '[]')),

  async reload() {
    State.profiles = await api.call('profiles:list');
    this.render();
  },

  temps: new Map(), // 빠른 연결 임시 프로파일

  byId(id) { return State.profiles.find((p) => p.id === id) || this.temps.get(id); },

  /** 비밀번호 여러 개(목록) 자동 시도 방식이고 목록이 있으면 true */
  usesList(p) { return p.pwMode === 'multi' && (p.pwList || []).length > 0; },

  isSSH(p) { return !p.protocol || p.protocol === 'ssh'; },

  protoLabel(p) { return { ssh: 'SSH', ftp: 'FTP', ftps: 'FTPS' }[p.protocol || 'ssh']; },

  render() {
    const q = $('#profileSearch').value.trim().toLowerCase();
    const list = $('#profileList');
    list.innerHTML = '';
    const items = State.profiles.filter((p) => !q ||
      [p.name, p.host, p.group, p.username].some((s) => (s || '').toLowerCase().includes(q)));
    const groups = new Map();
    for (const p of items) {
      const g = p.group || '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    const names = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'ko')));
    for (const g of names) {
      const collapsed = this.collapsed.has(g) && !q;
      if (g || names.length > 1) {
        list.append(el('div.group-head', {
          onclick: () => {
            if (this.collapsed.has(g)) this.collapsed.delete(g); else this.collapsed.add(g);
            localStorage.setItem('collapsedGroups', JSON.stringify([...this.collapsed]));
            this.render();
          },
        }, el('span.caret', collapsed ? '▸' : '▾'), g || '(그룹 없음)', el('span.count', String(groups.get(g).length))));
      }
      if (collapsed) continue;
      for (const p of groups.get(g)) list.append(this.renderItem(p));
    }
    if (!State.profiles.length) {
      list.append(el('div.empty', '등록된 서버가 없습니다.', el('br'),
        el('button.btn.small.primary', { style: { marginTop: '8px' }, onclick: () => this.edit(null) }, '＋ 서버 추가')));
    }
    $('#welcome') && ($('#btnWelcomeAdd').style.display = State.profiles.length ? 'none' : '');
  },

  renderItem(p) {
    const item = el('div.profile', {
      dataset: { id: p.id }, tabIndex: 0,
      title: `${p.name || p.host}\n더블클릭 또는 Enter: ${this.isSSH(p) ? '터미널' : '파일 관리자'} 열기 · 우클릭: 메뉴`,
      ondblclick: () => this.connectDefault(p),
      onkeydown: (e) => { if (e.key === 'Enter') this.connectDefault(p); if (e.key === 'Delete') this.remove(p); if (e.key === 'F2') this.edit(p); },
      oncontextmenu: (e) => { e.preventDefault(); this.menu(p, e.clientX, e.clientY); },
    },
    el('span.dot', { style: { background: p.color || '#5b8def' } }),
    el('div.pinfo',
      el('div.pname', p.name || p.host),
      el('div.psub', `${p.username ? p.username + '@' : ''}${p.host}:${p.port}`)),
    this.usesList(p) ? el('span.badge.vault', { title: `비밀번호 ${p.pwList.length}개 중 자동 시도` }, '🔑') : null,
    el('span.badge.' + (p.protocol || 'ssh'), this.protoLabel(p)),
    el('div.pactions',
      this.isSSH(p) ? el('button.btn.small.pact', { title: '터미널로 연결 (명령 입력)', onclick: (e) => { e.stopPropagation(); App.openTerminal(p); } }, '⌨ 터미널') : null,
      el('button.btn.small.pact', { title: '파일 관리자로 연결 (업로드·다운로드·편집)', onclick: (e) => { e.stopPropagation(); App.openFiles(p); } }, '🗂 파일')));
    return item;
  },

  connectDefault(p) {
    if (this.isSSH(p)) App.openTerminal(p); else App.openFiles(p);
  },

  menu(p, x, y) {
    showMenu(x, y, [
      this.isSSH(p) && { label: '⌨  터미널 열기', action: () => App.openTerminal(p) },
      { label: '🗂  파일 관리자 열기', action: () => App.openFiles(p) },
      this.isSSH(p) && { label: '⧉  터미널 + 파일 관리자', action: () => { App.openTerminal(p); App.openFiles(p); } },
      ...(Bookmarks.norm(p.bookmarks).length ? [
        '-',
        { label: '📁 즐겨찾기 폴더로 열기', header: true },
        ...Bookmarks.norm(p.bookmarks).slice(0, 15).map((b) => ({ label: '★ ' + Bookmarks.label(b), action: () => App.openFiles(p, { remoteDir: b.path, localDir: b.local }) })),
      ] : []),
      '-',
      this.isSSH(p) && { label: '🔑 서버 비밀번호 변경…', action: () => PwChange.forProfile(p) },
      { label: '편집', key: 'F2', action: () => this.edit(p) },
      { label: '복제', action: () => this.duplicate(p) },
      { label: '📤 이 프로파일 내보내기…', action: () => this.exportAll([p.id]) },
      p.group && { label: `📤 "${p.group}" 그룹 내보내기…`, action: () => this.exportAll(State.profiles.filter((x) => x.group === p.group).map((x) => x.id)) },
      { label: '삭제', key: 'Del', danger: true, action: () => this.remove(p) },
    ]);
  },

  async duplicate(p) {
    try { await api.call('profiles:duplicate', p.id); await this.reload(); } catch (e) { toast(e.message, 'error'); }
  },

  async remove(p) {
    if (!(await confirmBox('프로파일 삭제', `"${p.name || p.host}" 프로파일을 삭제할까요?\n저장된 비밀번호도 함께 삭제됩니다.`, { ok: '삭제', danger: true }))) return;
    await api.call('profiles:delete', p.id);
    await this.reload();
  },

  /** 접속 직전: 비밀번호도 키도 없으면 물어본다. 반환: override 객체 | null(취소) */
  async credentialsFor(p) {
    if (p.has_password || p.keyPath || this.usesList(p)) return {};
    const pw = el('input.input', { type: 'password' });
    const save = el('input', { type: 'checkbox' });
    const v = await modal({
      title: `${p.name || p.host} 비밀번호`,
      body: el('div',
        el('div.field-label', `${p.username || ''}@${p.host} 의 비밀번호`), pwField(pw),
        p.temp ? el('div.hint', '빠른 연결은 비밀번호를 저장하지 않습니다. 탭 우클릭 → "프로파일로 저장"으로 저장할 수 있습니다.') : el('label.check', save, ' 이 비밀번호를 프로파일에 저장 (암호화)')),
      buttons: [{ label: '취소', value: null }, { label: '연결', primary: true, value: () => ({ password: pw.value, save: save.checked }) }],
    });
    if (!v) return null;
    if (v.save && !p.temp) {
      await api.call('profiles:save', { id: p.id, password: v.password });
      await this.reload();
    }
    return { password: v.password };
  },

  /**
   * 인증 실패 후 비밀번호를 직접 입력받아 재시도. 이 프로파일의 비밀번호 목록에 추가하거나 비밀번호로 저장할 수 있다.
   * return override | null
   */
  async askAfterAuthFail(p, message) {
    const isTemp = !!p.temp;
    const n = (p.pwList || []).length;
    const pw = el('input.input', { type: 'password', placeholder: '새 비밀번호' });
    const toList = el('input', { type: 'checkbox', checked: !isTemp && (p.pwMode === 'multi' || !p.has_password) });
    const lLabel = el('input.input', { placeholder: '목록에 넣을 이름 (예: 2027년 1월)', value: `비밀번호 ${n + 1}` });
    const toProfile = el('input', { type: 'checkbox' });
    toList.addEventListener('change', () => { if (toList.checked) toProfile.checked = false; lLabel.disabled = !toList.checked; });
    toProfile.addEventListener('change', () => { if (toProfile.checked) toList.checked = false; lLabel.disabled = !toList.checked; });
    const v = await modal({
      title: `${p.name || p.host} — 인증 실패`,
      width: 520,
      body: el('div',
        el('div.err', message),
        el('div.field-label', `${p.username || ''}@${p.host} 의 비밀번호를 입력하면 다시 시도합니다.`), pwField(pw),
        !isTemp ? el('label.check', toList, ` 이 프로파일의 비밀번호 목록에 추가${n ? ` (지금 ${n}개)` : ''} — 다음부터 자동으로 시도`) : null,
        !isTemp ? lLabel : null,
        !isTemp && p.pwMode !== 'multi' ? el('label.check', toProfile, ' 이 프로파일의 비밀번호를 이것으로 바꿈') : null),
      buttons: [{ label: '취소', value: null }, { label: '다시 연결', primary: true, value: () => ({ password: pw.value }),
        validate: () => { if (!pw.value) { toast('비밀번호를 입력하세요.', 'error'); return false; } return true; } }],
    });
    if (!v) return null;
    if (!isTemp) {
      try {
        if (toList.checked) await api.call('profiles:addPw', p.id, { label: lLabel.value.trim(), password: v.password });
        else if (toProfile.checked) await api.call('profiles:save', { id: p.id, password: v.password });
        await this.reload();
      } catch (e) { toast(e.message, 'error'); }
    }
    return { password: v.password };
  },

  /* ---------------- 편집 대화상자 ---------------- */
  async edit(p) {
    const isNew = !p || !p.id;
    p = p || {};
    const f = {};
    const row = (label, input, hint) => el('div.form-row', el('label.form-label', label), el('div.form-input', input, hint ? el('div.hint', hint) : null));
    f.addr = el('input.input.mono', { placeholder: 'user@host:port 한 줄로 입력 → 아래 칸 자동 채움 (ftp://… sftp://… 가능)' });
    f.name = el('input.input', { value: p.name || '', placeholder: '(선택) 예) 운영 웹서버 1 — 비우면 사용자@호스트' });
    f.group = el('input.input', { value: p.group || '', placeholder: '예) 운영 / 개발', list: 'groupList' });
    const groupList = el('datalist#groupList', [...new Set(State.profiles.map((x) => x.group).filter(Boolean))].map((g) => el('option', { value: g })));
    f.protocol = el('select.input',
      el('option', { value: 'ssh' }, 'SSH (터미널 + SFTP)'),
      el('option', { value: 'ftp' }, 'FTP'),
      el('option', { value: 'ftps' }, 'FTPS (FTP over TLS, explicit)'));
    f.protocol.value = p.protocol || 'ssh';
    f.host = el('input.input', { value: p.host || '', placeholder: '192.168.0.10 또는 example.com' });
    f.port = el('input.input.port', { type: 'number', value: p.port || 22, min: 1, max: 65535 });
    f.username = el('input.input', { value: p.username || '', placeholder: 'root' });
    f.password = el('input.input', { type: 'password', placeholder: p.has_password ? '●●●● 저장됨 (👁 로 확인, 바꾸려면 입력)' : '비워두면 접속 시 물어봄' });
    f.clearPw = el('input', { type: 'checkbox' });
    f.keyPath = el('input.input', { value: p.keyPath || '', placeholder: '(선택) C:\\Users\\me\\.ssh\\id_rsa  — OpenSSH/PEM 형식' });
    const pickKey = el('button.btn.small', { type: 'button', onclick: async () => {
      const r = await api.call('dialog:openFile', { title: '개인키 선택' });
      if (r) f.keyPath.value = r;
    } }, '찾아보기');
    f.passphrase = el('input.input', { type: 'password', placeholder: p.has_passphrase ? '●●●● 저장됨 (👁 로 확인)' : '(키에 암호가 있는 경우)' });
    f.encoding = el('select.input', el('option', { value: 'auto' }, '자동 감지 (권장)'), State.encodings.map((e) => el('option', { value: e.id }, e.label)));
    f.encoding.value = p.encoding || 'auto';
    f.remoteDir = el('input.input', { value: p.remoteDir || '', placeholder: '(선택) /var/www  — 비우면 홈 폴더' });
    f.localDir = el('input.input', { value: p.localDir || '', placeholder: '(선택) D:\\work — 비우면 사용자 폴더' });
    const pickLocal = el('button.btn.small', { type: 'button', onclick: async () => {
      const r = await api.call('dialog:openDir'); if (r) f.localDir.value = r;
    } }, '찾아보기');
    f.startupCmd = el('textarea.input', { rows: 2, placeholder: '(선택) 접속 후 자동 실행할 명령, 줄마다 하나\n예) export LANG=ko_KR.UTF-8' }, p.startupCmd || '');
    f.ftpsInsecure = el('input', { type: 'checkbox', checked: !!p.ftpsInsecure });
    // 비밀번호 방식: 하나 / 여러 개(목록) 중 자동 시도
    const pwModeName = 'pwm' + Math.random().toString(36).slice(2);
    f.pwSingle = el('input', { type: 'radio', name: pwModeName, checked: p.pwMode !== 'multi' });
    f.pwMulti = el('input', { type: 'radio', name: pwModeName, checked: p.pwMode === 'multi' });
    const pwItems = (p.pwList || []).map((e) => ({ id: e.id, label: e.label, lastOk: e.lastOk, password: '', shown: false }));
    f.pwBox = el('div');
    let showAll = false;
    const pwFields = [];
    const drawList = () => {
      f.pwBox.innerHTML = '';
      pwFields.length = 0;
      pwItems.forEach((it, i) => {
        const lab = el('input.input.pw-label', { value: it.label, placeholder: `비밀번호 ${i + 1}` });
        const val = el('input.input.pw-val', { type: 'password', value: it.password, placeholder: it.id ? '●●●● 저장됨' : '비밀번호', title: it.id ? '바꾸려면 새 비밀번호 입력, 👁 로 확인' : '' });
        lab.addEventListener('input', () => { it.label = lab.value; });
        val.addEventListener('input', () => { it.password = val.value; });
        const fld = pwField(val, { reveal: it.id && p.id ? async () => (it.revealed = await api.call('profiles:revealPw', p.id, it.id)) : null, onToggle: (v) => { it.shown = v; } });
        fld.classList.add('pw-val-wrap');
        if (it.shown || showAll) fld.setShown(true);
        pwFields.push(fld);
        f.pwBox.append(el('div.pw-row',
          el('span.muted.small', { style: { width: '1.4rem', textAlign: 'right' } }, String(i + 1)),
          lab, fld,
          el('span.pw-ok', it.lastOk ? '✔ 최근' : ''),
          el('button.icon-btn.tiny', { type: 'button', title: '위로 (먼저 시도)', disabled: i === 0, onclick: () => { pwItems.splice(i - 1, 0, ...pwItems.splice(i, 1)); drawList(); } }, '▲'),
          el('button.icon-btn.tiny', { type: 'button', title: '아래로', disabled: i === pwItems.length - 1, onclick: () => { pwItems.splice(i + 1, 0, ...pwItems.splice(i, 1)); drawList(); } }, '▼'),
          el('button.icon-btn.tiny', { type: 'button', title: '삭제', onclick: () => { pwItems.splice(i, 1); drawList(); } }, '✕')));
      });
      f.pwBox.append(el('div.inline', { style: { marginTop: '4px' } },
        el('button.btn.small', { type: 'button', onclick: () => {
          pwItems.push({ label: '', password: '' });
          drawList();
          const rows = f.pwBox.querySelectorAll('.pw-val');
          rows[rows.length - 1].focus();
        } }, '+ 비밀번호 추가'),
        pwItems.length ? el('button.btn.small', { type: 'button', onclick: async () => {
          showAll = !showAll;
          pwItems.forEach((it) => { it.shown = showAll; });
          await Promise.all(pwFields.map((x) => x.setShown(showAll)));
          drawList();
        } }, showAll ? '🙈 모두 숨기기' : '👁 모두 보기') : null,
        p.has_password ? el('span.muted.small', '저장된 단일 비밀번호는 저장할 때 목록 맨 앞으로 옮겨집니다.') : null));
    };
    drawList();
    // 내용 인코딩 변환
    f.convEnabled = el('input', { type: 'checkbox', checked: !!p.convEnabled });
    const encOpts = () => State.encodings.map((e) => el('option', { value: e.id }, e.label));
    f.convRemote = el('select.input', { style: { width: 'auto' } }, encOpts());
    f.convRemote.value = p.convRemote || (p.encoding && p.encoding !== 'utf8' && p.encoding !== 'auto' ? p.encoding : 'euc-kr');
    f.convLocal = el('select.input', { style: { width: 'auto' } }, encOpts());
    f.convLocal.value = p.convLocal || 'utf8';
    f.convExts = el('input.input.mono', { value: p.convExts || '', placeholder: '비우면 기본 텍스트 확장자 (txt, log, java, xml, sql, sh, properties …)  /  * = 모든 텍스트 파일' });
    // 주소 한 줄 입력
    const fillFromAddr = (str) => {
      const a = parseAddress(str);
      if (!a) return false;
      if (a.protocol) { f.protocol.value = a.protocol; f.protocol.dispatchEvent(new Event('change')); }
      f.host.value = a.host;
      if (a.port) f.port.value = a.port;
      if (a.username) f.username.value = a.username;
      if (a.password) {
        if (f.pwMulti.checked) { pwItems.push({ label: '', password: a.password }); drawList(); }
        else f.password.value = a.password;
      }
      if (a.path) f.remoteDir.value = a.path;
      if (!f.name.value) f.name.value = a.host;
      return true;
    };
    f.addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (fillFromAddr(f.addr.value)) { f.addr.value = ''; f.password.focus(); } else toast('형식: user@host:port', 'error'); } });
    f.addr.addEventListener('change', () => { if (fillFromAddr(f.addr.value)) f.addr.value = ''; });
    // 호스트 칸에 user@host:port 를 붙여넣어도 자동 분리
    f.host.addEventListener('change', () => { if (/[@:]/.test(f.host.value) && !/^[0-9a-f:]+$/i.test(f.host.value)) fillFromAddr(f.host.value); });
    f.color = el('input', { type: 'color', value: p.color || '#5b8def' });

    const sshOnly = [], ftpsOnly = [];
    // 👁 로 꺼내 본 값은 기억해 두고, 바꾸지 않았으면 다시 저장하지 않음
    const revealed = {};
    const canReveal = (k) => (p.id ? async () => (revealed[k] = await api.call('profiles:revealPw', p.id, k)) : null);
    const pwRow = row('비밀번호', pwField(f.password, { reveal: p.has_password ? canReveal('profile') : null }),
      p.has_password ? el('label.check', f.clearPw, ' 저장된 비밀번호 삭제') : null);
    const listRow = row('비밀번호 목록', f.pwBox,
      '접속할 때 위에서부터 차례로 시도하고, 성공한 비밀번호를 기억해 다음 접속 때 가장 먼저 씁니다. 비밀번호가 바뀌면 여기에 새로 추가만 하면 됩니다.');
    const syncPw = () => {
      const multi = f.pwMulti.checked;
      listRow.style.display = multi ? '' : 'none';
      pwRow.style.display = multi ? 'none' : '';
      if (multi && !pwItems.length) { pwItems.push({ label: '', password: '' }); drawList(); }
    };
    f.pwSingle.addEventListener('change', syncPw);
    f.pwMulti.addEventListener('change', syncPw);
    const keyRow = row('개인키', el('div.inline', f.keyPath, pickKey)); sshOnly.push(keyRow);
    const ppRow = row('키 암호', pwField(f.passphrase, { reveal: p.has_passphrase ? canReveal('passphrase') : null })); sshOnly.push(ppRow);
    const scRow = row('접속 후 명령', f.startupCmd); sshOnly.push(scRow);
    const insRow = row('', el('label.check', f.ftpsInsecure, ' 서버 인증서 검증 안 함 (자체 서명 인증서)')); ftpsOnly.push(insRow);

    const bmEd = Bookmarks.editor(p.bookmarks, { remote: true });
    // 고급 설정: 처음 쓰는 사람은 몰라도 되는 항목. 값이 들어 있으면 펼친 채로 연다
    const hasAdv = !!(p.keyPath || p.has_passphrase || (p.encoding && p.encoding !== 'auto' && p.encoding !== 'utf8') || p.remoteDir || p.localDir ||
      (p.bookmarks || []).length || p.convEnabled || p.startupCmd || p.ftpsInsecure);
    const testOut = el('span.small.conn-test-out');
    const testBtn = el('button.btn.small', { type: 'button', onclick: () => testConn() }, '🔌 연결 테스트');
    const body = el('div.form', groupList,
      row('프로토콜', f.protocol),
      row('호스트', el('div.inline', f.host, el('span.muted', '포트'), f.port), 'IP 또는 도메인. user@host:port 를 붙여넣으면 사용자·포트까지 나눠 채웁니다.'),
      row('사용자', f.username),
      row('비밀번호 방식', el('div.radio-row',
        el('label', f.pwSingle, '비밀번호 하나'),
        el('label', f.pwMulti, '🔑 여러 개 중 자동 시도 (자주 바뀌는 경우)'))),
      pwRow,
      listRow,
      row('이름', f.name),
      row('그룹', el('div.inline', f.group, el('span.muted', '색상'), f.color)),
      row('', el('div.inline', testBtn, testOut)),
      el('details.adv', { open: hasAdv },
        el('summary', '고급 설정', el('span.muted.small', '  개인키, 한글 인코딩, 시작 폴더, 즐겨찾기, 내용 변환 …')),
      row('빠른 입력', f.addr, 'user@host:port 를 한 줄로 넣고 Enter → 위 칸 자동 채움 (ftp://… sftp://… 가능)'),
      keyRow, ppRow,
      row('인코딩', f.encoding, '기본은 자동 감지: 한글이 깨져 보이면 EUC-KR(CP949)로 알아서 바꿉니다. 직접 고르면 그 값으로 고정됩니다. (탭에서도 바로 변경 가능)'),
      row('원격 시작 폴더', f.remoteDir),
      row('즐겨찾기 폴더', bmEd.el, '파일 관리자 ★ 메뉴와 프로파일 우클릭 메뉴에 나옵니다. 로컬 폴더를 짝지어 두면 양쪽 패널이 함께 이동합니다. 프로파일을 내보내면 함께 들어갑니다.'),
      row('파일 내용 변환', el('div',
        el('label.check', { style: { marginTop: '5px' } }, f.convEnabled, ' 다운로드/업로드/편집 시 텍스트 파일 내용의 인코딩 변환'),
        el('div.inline', { style: { marginTop: '6px' } }, el('span.muted', '서버'), f.convRemote, el('span', '⇄'), el('span.muted', '이 PC'), f.convLocal),
        el('div', { style: { marginTop: '6px' } }, f.convExts)),
        '예) 서버의 EUC-KR 소스/로그를 PC에서는 UTF-8로 받고, 올릴 때는 다시 EUC-KR로. 바이너리와 이미 변환된 파일은 건너뜁니다. 파일 관리자 툴바에서도 켜고 끌 수 있습니다.'),
      row('로컬 시작 폴더', el('div.inline', f.localDir, pickLocal)),
      scRow, insRow),
      State.info && !State.info.encryptAvailable ? el('div.warn', '⚠ 이 시스템에서 OS 암호화를 사용할 수 없어 비밀번호가 난독화만 된 상태로 저장됩니다.') : null);

    let lastProto = f.protocol.value;
    const syncProto = () => {
      const v = f.protocol.value;
      sshOnly.forEach((r) => (r.style.display = v === 'ssh' ? '' : 'none'));
      ftpsOnly.forEach((r) => (r.style.display = v === 'ftps' ? '' : 'none'));
      const defPort = (x) => (x === 'ssh' ? 22 : 21);
      if (String(f.port.value) === String(defPort(lastProto)) || !f.port.value) f.port.value = defPort(v);
      lastProto = v;
    };
    f.protocol.addEventListener('change', syncProto);
    syncProto();
    syncPw();

    // 연결 테스트: 저장하지 않고 지금 입력한 값으로 접속해 본다
    let testing = false;
    const testConn = async () => {
      if (testing) return;
      if (!f.host.value.trim()) { toast('호스트를 입력하세요.', 'error'); f.host.focus(); return; }
      const d = collect(false);
      const plain = { password: f.pwMulti.checked ? '' : f.password.value, pwListPlain: f.pwMulti.checked ? pwItems.map((it) => it.password).filter(Boolean) : [], passphrase: f.passphrase.value };
      const hasSaved = p.has_password || (p.pwList || []).length;
      if (!plain.password && !plain.pwListPlain.length && !hasSaved && !f.keyPath.value.trim()) {
        const pw = await promptText('연결 테스트', `${d.username || '(사용자 없음)'}@${d.host} 비밀번호`, '', { password: true, hint: '테스트에만 쓰고 저장하지 않습니다.' });
        if (pw == null) return;
        plain.password = pw;
      }
      testing = true;
      testBtn.disabled = true;
      testOut.className = 'small conn-test-out';
      testOut.textContent = '접속하는 중…';
      try {
        const r = await api.call('conn:test', { ...d, ...plain, id: p.id || null });
        testOut.className = 'small conn-test-out ok';
        testOut.textContent = `✔ 연결 성공 (${(r.ms / 1000).toFixed(1)}초) · 홈 ${r.home}` + (r.encoding && r.encoding !== 'utf8' ? ` · 한글 ${encLabel(r.encoding)} 감지` : '');
      } catch (e) {
        testOut.className = 'small conn-test-out err';
        testOut.textContent = '✘ ' + e.message;
      }
      testing = false;
      testBtn.disabled = false;
    };

    const result = await modal({
      title: isNew ? '새 서버 추가' : '서버(프로파일) 편집',
      width: 620,
      body,
      buttons: [
        { label: '취소', value: null },
        !isNew && { label: '다른 이름으로 저장', value: () => collect(true) },
        { label: '저장', primary: true, value: () => collect(false), validate: () => {
          if (!f.host.value.trim()) { toast('호스트를 입력하세요.', 'error'); f.host.focus(); return false; }
          if (f.pwMulti.checked && pwItems.some((it) => !it.id && !it.password && it.label.trim())) {
            toast('비밀번호 목록에 비밀번호가 비어 있는 항목이 있습니다.', 'error'); return false;
          }
          return true;
        } },
      ].filter(Boolean),
    });
    function collect(asNew) {
      const out = {
        id: asNew ? undefined : p.id,
        name: f.name.value.trim() || (f.username.value.trim() ? f.username.value.trim() + '@' : '') + f.host.value.trim(),
        group: f.group.value.trim(),
        protocol: f.protocol.value,
        host: f.host.value.trim(),
        port: parseInt(f.port.value, 10),
        username: f.username.value.trim(),
        keyPath: f.keyPath.value.trim(),
        encoding: f.encoding.value,
        remoteDir: f.remoteDir.value.trim(),
        localDir: f.localDir.value.trim(),
        startupCmd: f.startupCmd.value,
        ftpsInsecure: f.ftpsInsecure.checked,
        color: f.color.value,
        pwMode: f.pwMulti.checked ? 'multi' : 'single',
        pwList: pwItems.filter((it) => it.id || it.password).map((it) => ({ id: it.id, label: it.label.trim(), password: it.password && it.password !== it.revealed ? it.password : undefined })),
        convEnabled: f.convEnabled.checked,
        convRemote: f.convRemote.value,
        convLocal: f.convLocal.value,
        convExts: f.convExts.value.trim(),
        bookmarks: bmEd.get(),
      };
      if (!f.pwMulti.checked) {
        if (f.clearPw.checked && !f.password.value) out.password = '';
        else if (f.password.value && f.password.value !== revealed.profile) out.password = f.password.value;
      }
      if (f.passphrase.value && f.passphrase.value !== revealed.passphrase) out.passphrase = f.passphrase.value;
      // 다른 이름으로 저장: 저장된 비밀번호(단일/목록)를 이어받으려면 복제 후 수정
      const pwUnchanged = !f.password.value || f.password.value === revealed.profile;
      if (asNew && ((pwUnchanged && p.has_password) || p.has_passphrase || (p.pwList || []).length)) out._copyFrom = p.id;
      return out;
    }
    if (!result) return null;
    try {
      let saved;
      if (result._copyFrom) {
        // 다른 이름으로 저장 + 비밀번호 유지: 복제 후 수정
        const dup = await api.call('profiles:duplicate', result._copyFrom);
        delete result._copyFrom;
        saved = await api.call('profiles:save', { ...result, id: dup.id });
      } else {
        saved = await api.call('profiles:save', result);
      }
      await this.reload();
      toast('저장했습니다.', 'ok', 1500);
      return saved;
    } catch (e) {
      toast('저장 실패: ' + e.message, 'error');
      return null;
    }
  },

  /* ---------------- 가져오기/내보내기 ---------------- */
  /**
   * 프로파일 내보내기 (빼내기). preselect: 처음에 체크해 둘 프로파일 id 목록 (없으면 전체)
   */
  async exportAll(preselect) {
    if (!State.profiles.length) return toast('내보낼 프로파일이 없습니다.', 'error');
    const sel = new Set(preselect && preselect.length ? preselect : State.profiles.map((p) => p.id));
    const list = el('div.target-list.pick-list');
    const count = el('span.muted.small');
    const groups = new Map();
    for (const p of State.profiles) { const g = p.group || '(그룹 없음)'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); }
    const draw = () => {
      list.innerHTML = '';
      for (const [g, ps] of groups) {
        const gcb = el('input', { type: 'checkbox', checked: ps.every((p) => sel.has(p.id)) });
        gcb.indeterminate = !gcb.checked && ps.some((p) => sel.has(p.id));
        gcb.addEventListener('change', () => { ps.forEach((p) => (gcb.checked ? sel.add(p.id) : sel.delete(p.id))); draw(); });
        list.append(el('label.pick-group', gcb, el('b', g), el('span.muted.small', ` ${ps.length}개`)));
        for (const p of ps) {
          const cb = el('input', { type: 'checkbox', checked: sel.has(p.id) });
          cb.addEventListener('change', () => { cb.checked ? sel.add(p.id) : sel.delete(p.id); draw(); });
          const pw = this.usesList(p) ? `🔑${p.pwList.length}` : p.has_password ? '🔒' : '';
          list.append(el('label.pick-item', cb, el('span.dot', { style: { background: p.color || '#888' } }),
            el('span', p.name || p.host), el('span.muted.small', ` ${this.protoLabel(p)} ${p.username ? p.username + '@' : ''}${p.host}:${p.port}`),
            pw ? el('span.small', { title: '저장된 비밀번호' }, ' ' + pw) : null));
        }
      }
      count.textContent = `${sel.size} / ${State.profiles.length}개 선택`;
    };
    draw();
    const inc = el('input', { type: 'checkbox' });
    const pass = el('input.input', { type: 'password', placeholder: '내보내기 파일 암호', disabled: true });
    const pass2 = el('input.input', { type: 'password', placeholder: '암호 확인', disabled: true });
    inc.addEventListener('change', () => { pass.disabled = pass2.disabled = !inc.checked; if (inc.checked) pass.focus(); });
    const r = await modal({
      title: '📤 프로파일 내보내기',
      width: 620,
      body: el('div',
        el('div.hint', '고른 프로파일을 파일(.json) 하나로 저장합니다. 다른 PC로 옮기거나 백업, 동료에게 전달할 때 쓰세요.'),
        el('div.inline', { style: { margin: '8px 0 4px' } },
          el('button.btn.small', { type: 'button', onclick: () => { State.profiles.forEach((p) => sel.add(p.id)); draw(); } }, '전체 선택'),
          el('button.btn.small', { type: 'button', onclick: () => { sel.clear(); draw(); } }, '선택 해제'),
          el('span.spacer'), count),
        list,
        el('label.check', inc, ' 비밀번호 포함 (비밀번호 목록 포함, AES-256 암호화)'),
        el('div.hint', '저장된 비밀번호는 이 PC의 Windows 계정에 묶여 있어서, 함께 옮기려면 별도 암호로 다시 암호화합니다. 가져올 때 이 암호가 필요합니다.'),
        pwField(pass), pwField(pass2)),
      buttons: [{ label: '취소', value: null }, { label: '파일로 저장…', primary: true, value: () => ({ inc: inc.checked, pass: pass.value }),
        validate: () => {
          if (!sel.size) { toast('내보낼 프로파일을 고르세요.', 'error'); return false; }
          if (inc.checked && (!pass.value || pass.value !== pass2.value)) { toast('암호가 비어 있거나 일치하지 않습니다.', 'error'); return false; }
          return true;
        } }],
    });
    if (!r) return;
    try {
      const ids = [...sel];
      const one = ids.length === 1 ? this.byId(ids[0]) : null;
      const suggest = one ? String(one.name || one.host).replace(/[\\/:*?"<>|\s]+/g, '_') : 'remote-profiles';
      const res = await api.call('profiles:export', r.inc, r.pass, ids, suggest);
      if (res) toast(`${res.count}개 프로파일을 내보냈습니다${r.inc ? ' (비밀번호 포함)' : ''}.\n${res.file}`, 'ok', 5000);
    } catch (e) { toast('내보내기 실패: ' + e.message, 'error'); }
  },

  /** 프로파일 가져오기 (넣기). file 을 주면 그 파일 (끌어다 놓기) */
  async importFile(file) {
    let peek;
    try {
      peek = await api.call('profiles:pickImport', file || null);
      if (!peek) return;
    } catch (e) { return toast('가져오기 실패: ' + e.message, 'error'); }
    if (!peek.items.length) return toast('파일에 프로파일이 없습니다.', 'error');
    const sel = new Set(peek.items.filter((it) => !it.dup).map((it) => it.idx));
    const list = el('div.target-list.pick-list');
    const count = el('span.muted.small');
    const draw = () => {
      list.innerHTML = '';
      for (const it of peek.items) {
        const cb = el('input', { type: 'checkbox', checked: sel.has(it.idx) });
        cb.addEventListener('change', () => { cb.checked ? sel.add(it.idx) : sel.delete(it.idx); draw(); });
        const pw = it.pwCount ? `🔑${it.pwCount}` : it.hasPassword ? '🔒' : '';
        list.append(el('label.pick-item', cb,
          el('span', it.name), el('span.muted.small', ` ${it.group ? it.group + ' · ' : ''}${(it.protocol || 'ssh').toUpperCase()} ${it.username ? it.username + '@' : ''}${it.host}:${it.port || ''}`),
          pw ? el('span.small', ' ' + pw) : null,
          it.dup ? el('span.dup-mark', { title: `이미 있는 프로파일: ${it.dup.name}` }, '이미 있음') : null));
      }
      count.textContent = `${sel.size} / ${peek.items.length}개 선택`;
    };
    draw();
    const dups = peek.items.filter((it) => it.dup).length;
    const dupName = 'dup' + Math.random().toString(36).slice(2);
    const dupReplace = el('input', { type: 'radio', name: dupName, checked: true });
    const dupNew = el('input', { type: 'radio', name: dupName });
    const pass = el('input.input', { type: 'password', placeholder: '내보낼 때 지정한 암호' });
    let result = null;
    const r = await modal({
      title: '📥 프로파일 가져오기',
      width: 620,
      body: el('div',
        el('div.hint.break', `${peek.file}${peek.exportedAt ? '  ·  ' + peek.exportedAt.slice(0, 16).replace('T', ' ') + ' 에 내보냄' : ''}`),
        el('div.inline', { style: { margin: '8px 0 4px' } },
          el('button.btn.small', { type: 'button', onclick: () => { peek.items.forEach((it) => sel.add(it.idx)); draw(); } }, '전체 선택'),
          el('button.btn.small', { type: 'button', onclick: () => { sel.clear(); draw(); } }, '선택 해제'),
          el('span.spacer'), count),
        list,
        dups ? el('div', { style: { marginTop: '8px' } },
          el('div.field-label', `같은 서버(호스트·포트·사용자)의 프로파일이 이미 ${dups}개 있습니다. 체크한 경우:`),
          el('div.radio-row', el('label', dupReplace, '기존 프로파일을 덮어쓰기'), el('label', dupNew, '새 프로파일로 따로 추가'))) : null,
        peek.encrypted ? el('div', { style: { marginTop: '8px' } }, el('div.field-label', '🔒 비밀번호가 들어 있는 파일입니다. 암호를 입력하세요.'), pwField(pass)) : null),
      buttons: [{ label: '취소', value: null }, { label: '가져오기', primary: true, value: () => result,
        // 가져오기를 여기서 실행: 암호가 틀리면 창을 닫지 않고 다시 입력받음 (틀리면 아무것도 바뀌지 않음)
        validate: async () => {
          if (!sel.size) { toast('가져올 프로파일을 고르세요.', 'error'); return false; }
          if (peek.encrypted && !pass.value) { toast('암호를 입력하세요.', 'error'); pass.focus(); return false; }
          try {
            result = await api.call('profiles:import', peek.file, pass.value, [...sel], dupReplace.checked ? 'replace' : 'new');
            return true;
          } catch (e) {
            toast('가져오기 실패: ' + e.message, 'error', 5000);
            if (peek.encrypted) { pass.select(); pass.focus(); }
            return false;
          }
        } }],
      onOpen: () => setTimeout(() => { if (peek.encrypted) pass.focus(); }, 0),
    });
    if (!r) return;
    await this.reload();
    toast(`프로파일 ${r.added}개 추가${r.replaced ? `, ${r.replaced}개 덮어씀` : ''}.`, 'ok', 4000);
  },

  async knownHosts() {
    const map = await api.call('knownhosts:list');
    const body = el('div.kh-list');
    const draw = (m) => {
      body.innerHTML = '';
      const keys = Object.keys(m);
      if (!keys.length) body.append(el('div.muted', '저장된 호스트 키가 없습니다.'));
      for (const k of keys) {
        body.append(el('div.kh-row', el('div', el('b', k), el('div.mono.small', m[k])),
          el('button.btn.small.danger', { onclick: async () => { await api.call('knownhosts:remove', k); delete m[k]; draw(m); } }, '삭제')));
      }
    };
    draw(map);
    await modal({ title: '신뢰하는 호스트 키', width: 620, body, buttons: [{ label: '닫기', value: true, primary: true }] });
  },
};

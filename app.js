(function () {
  'use strict';

  // ===== Firebase Config (내장) =====
  const FB_CONFIG = {
    apiKey: "AIzaSyA7XKSZYG6ZcOotH3JyNnaj4Xaq4l40Qhg",
    authDomain: "chogpan-oda.firebaseapp.com",
    projectId: "chogpan-oda",
    storageBucket: "chogpan-oda.firebasestorage.app",
    messagingSenderId: "356064548857",
    appId: "1:356064548857:web:ecc9edda7c2891e7bc8f28",
  };

  const STORAGE_KEY = 'chogpan_records_v2';
  const MANAGERS_KEY = 'chogpan_managers';
  let pastedInstallNote = '';

  // ===== 담당자별 입금요청 정보 (Firestore 기반) =====
  // state.paymentInfos = [{ id, managerName, phone, ssn, bank, account }, ...]

  function buildPayRequestText(r) {
    const managerName = r.managerName || '';
    const info = (state.paymentInfos || []).find((p) => p.managerName === managerName)
      || (state.paymentInfos || [])[0]
      || {};
    const lines = [];
    lines.push('📋 코웨이 렌탈 접수');
    lines.push('');
    lines.push(`☞ ${r.customerName}고객님 건 입금요청 드립니다.`);
    lines.push('');
    if (info.managerName) lines.push(`성함: ${info.managerName}`);
    if (info.phone)       lines.push(`핸드폰번호: ${info.phone}`);
    if (info.ssn)         lines.push(`주민번호: ${info.ssn}`);
    if (info.bank || info.account) lines.push(`계좌번호: ${info.bank || ''} ${info.account || ''}`.trim());
    return lines.join('\n');
  }

  async function loadPaymentInfosFromFirestore() {
    if (!state.fbEnabled) {
      state.paymentInfos = [];
      return;
    }
    try {
      const snap = await state.fbDb.collection('paymentInfos').get();
      state.paymentInfos = [];
      snap.forEach((doc) => state.paymentInfos.push({ id: doc.id, ...doc.data() }));
      state.paymentInfos.sort((a, b) => (a.managerName || '').localeCompare(b.managerName || ''));
    } catch (e) {
      console.warn('paymentInfos load error:', e);
      state.paymentInfos = [];
    }
  }

  async function fbSavePaymentInfo(data) {
    if (!state.fbEnabled) throw new Error('Firestore 미연결 상태입니다. 페이지를 새로고침 후 다시 시도하세요.');
    if (data.id) {
      // 수정
      const { id, ...fields } = data;
      await state.fbDb.collection('paymentInfos').doc(id).set(fields);
      const idx = state.paymentInfos.findIndex((p) => p.id === id);
      if (idx >= 0) state.paymentInfos[idx] = { ...data };
    } else {
      // 신규
      const ref = await state.fbDb.collection('paymentInfos').add(data);
      state.paymentInfos.push({ id: ref.id, ...data });
    }
  }

  async function fbDeletePaymentInfo(id) {
    await state.fbDb.collection('paymentInfos').doc(id).delete();
    state.paymentInfos = state.paymentInfos.filter((p) => p.id !== id);
  }

  function renderPayReqList() {
    const el = $('#payReqList');
    if (!el) return;
    const list = state.paymentInfos || [];
    if (list.length === 0) {
      el.innerHTML = '<p class="manager-empty">등록된 입금요청 정보가 없습니다.</p>';
      return;
    }
    el.innerHTML = list.map((p) => `
      <div class="payreq-item" data-id="${escapeHtml(p.id || '')}">
        <div class="payreq-item-info">
          <strong>${escapeHtml(p.managerName || '')}</strong>
          <span>${escapeHtml(p.phone || '')}${p.ssn ? ' · ' + escapeHtml(p.ssn) : ''}</span>
          <span>${escapeHtml(p.bank || '')} ${escapeHtml(p.account || '')}</span>
        </div>
        <div class="payreq-item-btns">
          <button class="btn btn-sm btn-outline" onclick="window._editPayReq('${escapeHtml(p.id || '')}')">수정</button>
          <button class="btn btn-sm btn-danger" onclick="window._deletePayReq('${escapeHtml(p.id || '')}')">삭제</button>
        </div>
      </div>`).join('');
  }

  window._deletePayReq = async (id) => {
    if (!confirm('이 입금요청 정보를 삭제할까요?')) return;
    try {
      await fbDeletePaymentInfo(id);
      renderPayReqList();
      showToast('삭제되었습니다.', 'info');
    } catch (e) {
      showToast('삭제 실패: ' + e.message, 'error');
    }
  };

  window._editPayReq = (id) => {
    const p = (state.paymentInfos || []).find((x) => x.id === id);
    if (!p) return;
    $('#payReqAddName').value  = p.managerName || '';
    $('#payReqAddPhone').value = p.phone || '';
    $('#payReqAddSSN').value   = p.ssn || '';
    $('#payReqAddBank').value  = p.bank || '';
    $('#payReqAddAccount').value = p.account || '';
    $('#savePayReqAddBtn').dataset.editId = id;
    $('#savePayReqAddBtn').textContent = '💾 수정 저장';
    $('#payReqAddName').focus();
  };

  let state = {
    records: [],
    managers: [],
    products: [],
    paymentInfos: [],
    fbApp: null,
    fbDb: null,
    fbEnabled: false,
    currentDetail: null,
    searchQuery: '',
    monthFilter: '',
    managerFilter: '',
    showHiddenRecords: false,
    unsubscribe: null,
  };

  // ===== 담당자 관리 (Firestore 기반) =====
  function loadManagers() {
    // localStorage 폴백 (Firestore 연결 전 빠른 로드)
    try {
      const raw = localStorage.getItem(MANAGERS_KEY);
      state.managers = raw ? JSON.parse(raw) : [];
    } catch { state.managers = []; }
  }
  function saveManagers() {
    localStorage.setItem(MANAGERS_KEY, JSON.stringify(state.managers));
  }

  // Firestore에서 담당자 목록 불러오기
  async function loadManagersFromFirestore() {
    if (!state.fbEnabled) return;
    try {
      const snap = await state.fbDb.collection('managers').orderBy('name').get();
      if (!snap.empty) {
        state.managers = [];
        snap.forEach((doc) => state.managers.push(doc.data().name));
        saveManagers();
        refreshManagerSelect();
        renderManagerList();
      } else if (state.managers.length > 0) {
        for (const name of state.managers) {
          await state.fbDb.collection('managers').add({ name, createdAt: Date.now() });
        }
      }
      // 기본 담당자 손진호 없으면 자동 추가
      if (!state.managers.includes('손진호')) {
        await fbAddManager('손진호');
        refreshManagerSelect();
        renderManagerList();
      }
      // 기본값 손진호 선택
      const sel = $('#managerName');
      if (sel && !sel.value) sel.value = '손진호';
    } catch (e) {
      console.warn('managers load error:', e);
    }
  }

  async function fbAddManager(name) {
    if (state.fbEnabled) {
      await state.fbDb.collection('managers').add({ name, createdAt: Date.now() });
    }
    if (!state.managers.includes(name)) {
      state.managers.push(name);
      state.managers.sort();
      saveManagers();
    }
  }

  async function fbDeleteManager(name) {
    if (state.fbEnabled) {
      const snap = await state.fbDb.collection('managers').where('name', '==', name).get();
      const batch = state.fbDb.batch();
      snap.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
    state.managers = state.managers.filter((m) => m !== name);
    saveManagers();
  }
  function getManagerOptions() {
    const base = '<option value="">-- 선택 --</option>';
    return base + state.managers.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
  }
  function refreshManagerSelect() {
    const sel = $('#managerName');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = getManagerOptions();
    if (current) sel.value = current;
  }

  const $ = (sel, ctx = document) => ctx.querySelector(sel);
  const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  }

  // ===== Toast =====
  function showToast(msg, type = 'info', ms = 2500) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.className = 'toast ' + type;
    el.textContent = msg;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), ms);
  }

  // ===== Format helpers =====
  function formatPhone(v) {
    v = v.replace(/\D/g, '').slice(0, 11);
    if (v.length < 4) return v;
    if (v.length < 8) return v.slice(0, 3) + '-' + v.slice(3);
    if (v.length === 10) return v.slice(0, 3) + '-' + v.slice(3, 6) + '-' + v.slice(6);
    return v.slice(0, 3) + '-' + v.slice(3, 7) + '-' + v.slice(7);
  }
  function formatCard(v) {
    v = v.replace(/\D/g, '').slice(0, 16);
    const parts = [];
    for (let i = 0; i < v.length; i += 4) parts.push(v.slice(i, i + 4));
    return parts.join('-');
  }
  function formatDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function formatBirthday(dateStr) {
    if (!dateStr) return '';
    // 숫자 8자리 형식 처리 (19800101)
    const s = String(dateStr).replace(/\D/g, '');
    if (s.length === 8) {
      return `${s.slice(0,4)}년 ${s.slice(4,6)}월 ${s.slice(6,8)}일`;
    }
    // 기존 date 형식 처리 (2000-01-01)
    const d = new Date(dateStr);
    if (isNaN(d)) return dateStr;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}년 ${pad(d.getMonth() + 1)}월 ${pad(d.getDate())}일`;
  }
  function formatCardExpiry(monthStr) {
    if (!monthStr) return '';
    const [y, m] = monthStr.split('-');
    if (!y || !m) return monthStr;
    return `${m}/${y.slice(2)}`;
  }
  function formatFee(v) {
    if (!v) return '';
    return Number(v).toLocaleString('ko-KR') + '원';
  }
  function escapeHtml(str) {
    if (str == null) return '';
    return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function maskAccountNumber(num) {
    if (!num) return '';
    const s = num.replace(/\D/g, '');
    if (s.length <= 5) return '*'.repeat(s.length);
    return s.slice(0, 3) + '*'.repeat(s.length - 5) + s.slice(-2);
  }
  function maskCardNumber(num) {
    if (!num) return '';
    const parts = num.replace(/\D/g, '').match(/.{1,4}/g) || [];
    return parts.map((p, i) => (i === 1 || i === 2) ? '****' : p).join('-');
  }

  // ===== Firebase Init =====
  function initFirebase() {
    if (state.fbEnabled) return true;
    try {
      if (typeof firebase === 'undefined') throw new Error('firebase SDK not loaded');
      if (firebase.apps && firebase.apps.length > 0) {
        state.fbApp = firebase.app();
      } else {
        state.fbApp = firebase.initializeApp(FB_CONFIG);
      }
      state.fbDb = firebase.firestore();
      state.fbEnabled = true;
      return true;
    } catch (e) {
      console.error('Firebase init error:', e);
      state.fbEnabled = false;
      return false;
    }
  }

  // ===== Firestore CRUD =====
  async function fbAdd(record) {
    const toSave = { ...record };
    delete toSave.id; // Firestore doc ID = record.id
    await state.fbDb.collection('rentalReceipts').doc(record.id).set(toSave);
    return record.id;
  }

  async function fbUpdate(id, data) {
    await state.fbDb.collection('rentalReceipts').doc(id).update(data);
  }

  async function fbDelete(id) {
    await state.fbDb.collection('rentalReceipts').doc(id).delete();
  }

  // ===== 엑셀/CSV 파싱 =====
  async function parseProductFile(file) {
    const name = file.name.toLowerCase();
    if (name.endsWith('.csv') || name.endsWith('.txt')) {
      return parseCsvProducts(await file.text());
    }
    // xlsx/xls → SheetJS 사용
    if (typeof XLSX === 'undefined') throw new Error('엑셀 파싱 라이브러리 로드 실패. 인터넷 연결을 확인하고 페이지를 새로고침하세요.');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });

    // 코웨이 탭 찾기
    let sheetName = wb.SheetNames.find((n) =>
      n.replace(/\s/g,'').includes('코웨이') ||
      n.toLowerCase().replace(/\s/g,'').includes('coway')
    );
    if (!sheetName) {
      // 없으면 첫 번째 시트 사용
      sheetName = wb.SheetNames[0];
    }
    console.log('사용 시트:', sheetName, '/ 전체 시트:', wb.SheetNames);

    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    console.log('총 행 수:', rows.length, '/ 샘플 첫행:', rows[0]);

    const products = parseRowsToProducts(rows);
    console.log('파싱된 제품 수:', products.length);
    if (products.length > 0) {
      console.log('첫 제품 샘플:', products[0]);
      const withPromo = products.filter(p => p.promo && p.promo.trim());
      console.log('프로모션 있는 제품 수:', withPromo.length, '/ 샘플:', withPromo[0]);
    }
    return products;
  }

  function parseRowsToProducts(rows) {
    const products = [];
    let lastTitle = '';
    let lastModel = '';

    // 헤더 행 찾기
    let dataStart = 0;
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
      const joined = rows[i].join('').replace(/\s/g, '').toLowerCase();
      if (joined.includes('타이틀') || joined.includes('모델명') || joined.includes('관리구분')) {
        dataStart = i + 1;
        console.log('헤더 행 발견 (행', i, '):', rows[i]);
        break;
      }
    }

    // 컬럼 인덱스 동적 탐지
    let colTitle = 0, colModel = 1, colManageType = 2, colContract = 3;
    let colCycle = 4, colPromo = -1, colPeriod = -1, colFee = -1, colFee133 = -1;

    if (dataStart > 0) {
      const header = rows[dataStart - 1].map((c) => String(c).trim());
      console.log('헤더 컬럼:', header);
      header.forEach((h, i) => {
        const lh = h.replace(/\s/g, '').toLowerCase();
        if (lh.includes('타이틀') || lh === 'title') colTitle = i;
        else if (lh.includes('모델명') || lh === 'model') colModel = i;
        else if (lh.includes('관리구분') || lh.includes('managetype')) colManageType = i;
        else if (lh.includes('약정명')) colContract = i;
        else if (lh.includes('관리주기') || lh.includes('cycle')) colCycle = i;
        else if (lh.includes('프로모션') || lh.includes('promo')) colPromo = i;
        else if (lh.includes('렌탈기간') || lh.includes('period')) colPeriod = i;
        else if (lh.includes('렌탈료') && !lh.includes('13')) colFee = i;
        else if (lh.includes('13.3') || lh.includes('제외')) colFee133 = i;
      });
      console.log('컬럼 인덱스 → title:', colTitle, 'model:', colModel, 'manage:', colManageType, 'contract:', colContract, 'promo:', colPromo, 'fee:', colFee);
    }

    if (colFee === -1) colFee = 9;
    if (colFee133 === -1) colFee133 = 10;
    if (colPeriod === -1) colPeriod = 8;
    if (colPromo === -1) colPromo = 6; // 기본값: 타이틀|모델명|관리구분|약정명|관리주기|프로모션 → 인덱스 5, 또는 9개월내재접수 포함 시 6

    for (let i = dataStart; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.length < 6) continue;

      let title = String(row[colTitle] || '').trim();
      let model = String(row[colModel] || '').trim();

      // 빈 타이틀/모델 이전 값으로 채우기
      if (title) lastTitle = title;
      else title = lastTitle;
      if (model) lastModel = model;
      else model = lastModel;

      const manageType = String(row[colManageType] || '').trim();
      const contractTerm = String(row[colContract] || '').trim();
      const manageCycle = String(row[colCycle] || '').trim();
      const promo = String(row[colPromo] || '').trim();
      const rentalPeriod = colPeriod >= 0 ? String(row[colPeriod] || '').trim() : '';

      // 렌탈료: 해당 컬럼에서 먼저 시도, 없으면 뒤에서 숫자 찾기
      let rentalFee = parseInt(String(row[colFee] || '').replace(/[^0-9]/g, '') || '0', 10);
      let fee133 = parseInt(String(row[colFee133] || '').replace(/[^0-9]/g, '') || '0', 10);

      // 렌탈료가 0이면 행 전체에서 숫자 컬럼 탐색 (5~12번째 컬럼)
      if (!rentalFee) {
        for (let c = 5; c < Math.min(row.length, 13); c++) {
          const v = parseInt(String(row[c] || '').replace(/[^0-9]/g, '') || '0', 10);
          if (v >= 5000 && v <= 500000) { rentalFee = v; break; }
        }
      }

      if (!title || !contractTerm || !rentalFee) continue;
      // 헤더행 스킵 — title이 '타이틀'인 진짜 헤더만 스킵
      if (title === '타이틀') continue;
      // 빈 행 스킵
      if (title.length < 2) continue;

      // manageType이 헤더값이면 빈 문자열로 변환
      let finalManageType = (manageType === '관리구분' || manageType === '관리방식') ? '' : manageType;

      // contractTerm에 '_'가 포함된 경우 (예: "5년약정_스페셜체인지")
      // manageType이 없으면 '_' 뒤를 관리방식으로 사용, contractTerm은 전체 유지
      let finalContractTerm = contractTerm;
      if (contractTerm.includes('_') && !finalManageType) {
        const parts = contractTerm.split('_');
        finalManageType = parts[1] || '';
      }

      products.push({ title, model, manageType: finalManageType, contractTerm: finalContractTerm, manageCycle, rentalPeriod, rentalFee, fee133, promo });
    }
    return products;
  }

  function parseCsvProducts(text) {
    const lines = text.split('\n').map((l) => l.trim()).filter((l) => l);
    const rows = lines.map((line) => line.split(',').map((c) => c.replace(/^"|"$/g, '').trim()));
    return parseRowsToProducts(rows);
  }

  // ===== Products Firestore =====
  async function loadProductsFromFirestore() {
    const fallback = window.COWAY_PRODUCTS || [];
    if (!state.fbEnabled) {
      state.products = fallback;
      buildProductSelect();
      updateProductCountInfo();
      return;
    }
    try {
      const snap = await state.fbDb.collection('products').get();
      if (snap.empty) {
        state.products = fallback;
      } else {
        state.products = [];
        snap.forEach((doc) => state.products.push({ id: doc.id, ...doc.data() }));
      }
    } catch (e) {
      console.warn('products load error:', e);
      state.products = fallback;
    }
    buildProductSelect();
    updateProductCountInfo();
  }

  async function uploadProductsToFirestore(products) {
    if (!state.fbEnabled) throw new Error('Firestore 미연결');

    // 기존 전체 삭제 (반복해서 완전 삭제 보장)
    let deleteCount = 0;
    while (true) {
      const snap = await state.fbDb.collection('products').limit(500).get();
      if (snap.empty) break;
      const batch = state.fbDb.batch();
      snap.forEach((doc) => { batch.delete(doc.ref); deleteCount++; });
      await batch.commit();
    }

    // 새 데이터 500개씩 배치 업로드
    let uploadCount = 0;
    for (let i = 0; i < products.length; i += 500) {
      const addBatch = state.fbDb.batch();
      products.slice(i, i + 500).forEach((p) => {
        const ref = state.fbDb.collection('products').doc();
        addBatch.set(ref, {
          title: p.title || '',
          model: p.model || '',
          manageType: p.manageType || '',
          contractTerm: p.contractTerm || '',
          manageCycle: p.manageCycle || '',
          rentalPeriod: p.rentalPeriod || '',
          rentalFee: p.rentalFee || 0,
          fee133: p.fee133 || 0,
          promo: p.promo || '',
        });
        uploadCount++;
      });
      await addBatch.commit();
    }
    state.products = products;
    buildProductSelect();
    updateProductCountInfo();
  }

  // ===== LocalStorage fallback =====
  function loadLocalRecords() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  }
  function saveLocalRecords() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.records));
  }

  // ===== Realtime listener =====
  function startRealtimeSync() {
    if (!state.fbEnabled || state.unsubscribe) return;
    state.unsubscribe = state.fbDb
      .collection('rentalReceipts')
      .orderBy('createdAt', 'desc')
      .onSnapshot((snap) => {
        state.records = [];
        snap.forEach((doc) => {
          state.records.push({ id: doc.id, ...doc.data() });
        });
        saveLocalRecords();
        renderList();
        refreshMonthFilter();
        refreshManagerFilter();
        refreshDbMonthFilter();
        refreshDbManagerFilter();
        updateDbStats();
      }, (err) => {
        console.error('Realtime sync error:', err);
        showToast('Firestore 실시간 연결 오류', 'error');
      });
  }

  // ===== Save / Delete =====
  async function saveRecord(data) {
    const now = Date.now();
    const record = {
      id: uid(),
      createdAt: now,
      updatedAt: now,
      ...data,
    };

    if (state.fbEnabled) {
      await fbAdd(record);
      // Realtime listener will update state.records automatically
    } else {
      state.records.unshift(record);
      saveLocalRecords();
      renderList();
    }
    return record;
  }

  async function deleteRecord(id) {
    if (state.fbEnabled) {
      await fbDelete(id);
      // Realtime listener handles removal
    } else {
      const idx = state.records.findIndex((r) => r.id === id);
      if (idx < 0) return false;
      state.records.splice(idx, 1);
      saveLocalRecords();
      renderList();
    }
    return true;
  }

  async function setPaymentCompleted(id, completed) {
    const record = state.records.find((r) => r.id === id);
    if (!record) throw new Error('접수 정보를 찾을 수 없습니다.');
    const updates = {
      paymentCompleted: completed,
      paymentCompletedAt: completed ? Date.now() : null,
      updatedAt: Date.now(),
    };
    if (state.fbEnabled) {
      await fbUpdate(id, updates);
      Object.assign(record, updates);
      renderList();
    } else {
      Object.assign(record, updates);
      saveLocalRecords();
      renderList();
    }
  }

  async function setRecordHidden(id, hidden) {
    const record = state.records.find((r) => r.id === id);
    if (!record) throw new Error('접수 정보를 찾을 수 없습니다.');
    const updates = {
      isHidden: hidden,
      hiddenAt: hidden ? Date.now() : null,
      updatedAt: Date.now(),
    };
    if (state.fbEnabled) {
      await fbUpdate(id, updates);
    }
    Object.assign(record, updates);
    if (!state.fbEnabled) saveLocalRecords();
    renderList();
  }

  // ===== Form =====
  function readForm() {
    const pastedData = extractReceptionPaste($('#receptionPasteText')?.value || '');
    if (pastedData.installDate) {
      pastedInstallNote = `설치 희망일: ${pastedData.installDate}`;
      syncOtherDiscount();
    }
    const fd = new FormData($('#rentalForm'));
    const data = {};
    fd.forEach((v, k) => { data[k] = v; });
    if (data.bankName === '__custom__') data.bankName = $('#bankNameCustom')?.value.trim() || '';
    return data;
  }

  const receptionFieldLabels = {
    managerName: '담당자', customerName: '성함', customerPhone: '핸드폰 번호',
    birthDate: '생년월일', installAddress: '설치 주소', bankName: '은행명', bankNameCustom: '은행명',
    accountHolder: '예금주', accountNumber: '계좌번호', cardCompany: '카드사',
    cardHolder: '카드소유주', cardNumber: '카드번호', cardExpiry: '카드 유효기간'
  };

  function isValidBirthDate(value) {
    if (!/^\d{8}$/.test(value)) return false;
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(4, 6));
    const day = Number(value.slice(6, 8));
    const date = new Date(year, month - 1, day);
    const today = new Date();
    return year >= 1900 && date.getFullYear() === year && date.getMonth() === month - 1 &&
      date.getDate() === day && date <= today;
  }

  function isValidCardNumber(value) {
    const digits = value.replace(/\D/g, '');
    if (!/^\d{16}$/.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < digits.length; i += 1) {
      let n = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) n = n > 4 ? n * 2 - 9 : n * 2;
      sum += n;
    }
    return sum % 10 === 0;
  }

  function getReceptionFieldError(id, value, showRequired = false, allowPartial = false) {
    const trimmed = String(value || '').trim();
    if (!trimmed) return showRequired ? `${receptionFieldLabels[id]}을(를) 입력하거나 선택하세요.` : '';
    const digits = trimmed.replace(/\D/g, '');
    const phoneMinLength = digits.startsWith('010') ? 11 : 10;
    if (allowPartial && ((id === 'customerPhone' && digits.length < phoneMinLength) ||
        (id === 'birthDate' && digits.length < 8) ||
        (id === 'accountNumber' && digits.length < 10) ||
        (id === 'cardNumber' && digits.length < 16) ||
        (id === 'installAddress' && trimmed.length < 5))) return '';
    if (id === 'customerPhone' && !/^(?:010-?\d{4}-?\d{4}|01[16789]-?\d{3,4}-?\d{4})$/.test(trimmed)) {
      return '핸드폰 번호를 010-0000-0000 형식으로 입력하세요.';
    }
    if (id === 'birthDate' && !isValidBirthDate(trimmed)) {
      return '생년월일을 실제 날짜인 8자리 숫자(예: 19800101)로 입력하세요.';
    }
    if (id === 'installAddress' && trimmed.length < 5) {
      return '설치 주소를 상세 주소까지 5자 이상 입력하세요.';
    }
    if (id === 'accountNumber' && !/^\d{10,16}$/.test(trimmed)) {
      return '계좌번호는 하이픈 없이 10~16자리 숫자로 입력하세요.';
    }
    if (id === 'cardNumber' && !isValidCardNumber(trimmed)) {
      return '유효한 16자리 카드번호를 입력하세요.';
    }
    if (id === 'cardExpiry') {
      const match = /^(\d{4})-(\d{2})$/.exec(trimmed);
      const thisMonth = new Date();
      if (!match || Number(match[2]) < 1 || Number(match[2]) > 12 ||
          Number(match[1]) < thisMonth.getFullYear() ||
          (Number(match[1]) === thisMonth.getFullYear() && Number(match[2]) < thisMonth.getMonth() + 1)) {
        return '유효기간은 이번 달 이후로 선택하세요.';
      }
    }
    if (id === 'cardHolder' && trimmed !== $('#customerName')?.value.trim()) {
      return '카드소유주는 고객명과 동일해야 합니다.';
    }
    return '';
  }

  function setReceptionFieldValidation(id, showRequired = false, allowPartial = false) {
    const field = $(`#${id}`);
    if (!field) return '';
    const message = getReceptionFieldError(id, field.value, showRequired, allowPartial);
    const group = field.closest('.form-group');
    if (!group) return message;
    let help = group.querySelector(`.field-error[data-for="${id}"]`);
    if (message) {
      if (!help) {
        help = document.createElement('p');
        help.className = 'field-error';
        help.dataset.for = id;
        help.setAttribute('role', 'alert');
        group.appendChild(help);
      }
      help.textContent = message;
      field.classList.add('field-invalid');
      field.setAttribute('aria-invalid', 'true');
    } else {
      help?.remove();
      field.classList.remove('field-invalid');
      field.removeAttribute('aria-invalid');
    }
    return message;
  }

  function validateReceptionFields(showRequired = false) {
    const ids = ['managerName', 'customerName', 'customerPhone', 'birthDate', 'installAddress'];
    const payMethod = document.querySelector('input[name="payMethod"]:checked')?.value;
    if (payMethod === '계좌이체') ids.push($('#bankName')?.value === '__custom__' ? 'bankNameCustom' : 'bankName', 'accountNumber');
    if (payMethod === '신용카드') ids.push('cardCompany', 'cardNumber', 'cardExpiry');
    return ids.map((id) => setReceptionFieldValidation(id, showRequired)).filter(Boolean);
  }

  function clearReceptionFieldValidation() {
    Object.keys(receptionFieldLabels).forEach((id) => {
      const field = $(`#${id}`);
      field?.classList.remove('field-invalid');
      field?.removeAttribute('aria-invalid');
    });
    $$('.field-error[data-for]').forEach((el) => el.remove());
  }

  function syncLinkedHolderNames() {
    const name = $('#customerName')?.value.trim() || '';
    ['accountHolder', 'cardHolder'].forEach((id) => {
      const input = $(`#${id}`);
      const display = $(`#${id}Display`);
      if (input) input.value = name;
      if (display) {
        display.textContent = name || '고객명 입력 시 자동 표시됩니다.';
        display.classList.toggle('is-empty', !name);
      }
    });
  }

  const RECEPTION_REQUEST_TEMPLATE = `💧 렌탈 접수 정보 안내

안녕하세요~ 😊
렌탈 접수를 위해 아래 내용을 작성하신 후 문자로 보내주세요.

👤 성함 ㅡ
📱 핸드폰번호 ㅡ
📡 통신사 ㅡ
🎂 생년월일 ㅡ
🏠 설치주소 ㅡ

💳 결제방식(은행 or 카드 중 선택) ㅡ
※ 계약자 본인 명의만 가능합니다.

🏦 은행명 or 카드명 ㅡ
🔢 계좌번호 or 카드번호 ㅡ

📅 설치 원하시는 날짜 ㅡ

감사합니다~^^`;

  async function sendReceptionRequestTemplate() {
    const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    const isMobile = isAppleMobile || /Android/i.test(navigator.userAgent);
    if (isMobile) {
      const separator = isAppleMobile ? '&' : '?';
      window.location.href = `sms:${separator}body=${encodeURIComponent(RECEPTION_REQUEST_TEMPLATE)}`;
      showToast('문자 앱을 열었습니다. 받는 고객을 선택하세요.', 'success');
      return;
    }
    const copied = await copyToClipboard(RECEPTION_REQUEST_TEMPLATE);
    showToast(copied ? '접수양식이 복사되었습니다. 문자에 붙여넣으세요.' : '접수양식 복사에 실패했습니다.', copied ? 'success' : 'error');
  }

  function extractReceptionPaste(text) {
    const definitions = [
      ['customerName', /^(?:성함|성명|고객명|이름)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['customerPhone', /^(?:핸드폰\s*번호|휴대폰\s*번호|핸드폰|휴대폰|연락처)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['telecom', /^(?:통신사|통신망)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['birthDate', /^(?:생년월일|생일)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['installAddress', /^(?:설치\s*주소|주소)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['payMethod', /^(?:결제\s*방식)(?:\s*\([^)]*\))?\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['company', /^(?:은행명?\s*또는\s*카드명|은행명?\s*or\s*카드명|은행명|카드명|카드사)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['paymentNumber', /^(?:계좌\s*또는\s*카드번호|계좌번호\s*or\s*카드번호|계좌\s*번호|카드\s*번호)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
      ['installDate', /^(?:설(?:치|지)\s*원하시는\s*날짜|설(?:치|지)\s*원하는\s*날짜|설(?:치|지)\s*희망일|설(?:치|지)\s*희망\s*날짜|설(?:치|지)\s*날짜)\s*(?:[ㅡ:：]|-\s*)?\s*(.*)$/i],
    ];
    const lines = String(text || '').replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean);
    const normalizeLine = (line) => line.replace(/^[^가-힣A-Za-z0-9]+/, '').trim();
    const result = {};
    for (let i = 0; i < lines.length; i += 1) {
      const line = normalizeLine(lines[i]);
      if (/본인\s*명의|계약자.*명의/.test(line)) continue;
      const matched = definitions.find(([, regex]) => regex.test(line));
      if (!matched) continue;
      const match = matched[1].exec(line);
      let value = (match?.[1] || '').trim();
      const nextLine = lines[i + 1] ? normalizeLine(lines[i + 1]) : '';
      if (!value && nextLine && !definitions.some(([, regex]) => regex.test(nextLine))) {
        value = nextLine;
        i += 1;
      }
      if (value) result[matched[0]] = value;
    }

    // "자동이체(부산은행 087-12-041555-0 예금주: 홍길동)"처럼
    // 결제 정보가 한 줄에 함께 들어온 경우 은행명과 계좌번호를 분리한다.
    const paymentDetail = result.payMethod || '';
    if (paymentDetail && /자동\s*이체|계좌\s*이체|은행/.test(paymentDetail)) {
      const detail = paymentDetail.replace(/^[^(]*\(?\s*/, '').replace(/\)?\s*$/, '').trim();
      const bankMatch = detail.match(/([가-힣A-Za-z0-9]+(?:은행|뱅크|농협|수협|신협|새마을금고))/i);
      const accountMatch = detail.match(/\b(\d{2,6}(?:-\d{1,8}){1,5})\b|\b(\d{10,16})\b/);
      const holderMatch = detail.match(/예금주\s*(?:[:：ㅡ]|-\s*)?\s*([^,)]+)/i);
      if (!result.company && bankMatch) result.company = bankMatch[1].trim();
      if (!result.paymentNumber && accountMatch) result.paymentNumber = (accountMatch[1] || accountMatch[2]).trim();
      if (!result.accountHolder && holderMatch) result.accountHolder = holderMatch[1].trim();
    }
    return result;
  }

  function setReceptionValue(id, value) {
    const el = $(`#${id}`);
    if (!el) return;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function selectMatchingOption(select, rawValue, aliases = {}) {
    if (!select || !rawValue) return false;
    const normalized = String(rawValue).replace(/\s/g, '').toLowerCase();
    const aliasValue = Object.entries(aliases).find(([key]) => normalized.includes(key))?.[1] || '';
    const option = Array.from(select.options).find((opt) => {
      const value = opt.value.replace(/\s/g, '').toLowerCase();
      return value && value !== '__custom__' && (value === normalized || normalized.includes(value) || value.includes(normalized));
    });
    const selectedValue = option?.value || aliasValue;
    if (!selectedValue) return false;
    select.value = selectedValue;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function applyReceptionPaste() {
    const source = $('#receptionPasteText')?.value.trim() || '';
    const resultEl = $('#pasteReceptionResult');
    if (!source) {
      showToast('붙여넣을 접수 내용을 입력하세요.', 'error');
      $('#receptionPasteText')?.focus();
      return;
    }
    const data = extractReceptionPaste(source);
    const filled = [];
    pastedInstallNote = '';
    syncOtherDiscount();
    if (data.customerName) { setReceptionValue('customerName', data.customerName); filled.push('성함'); }
    if (data.customerPhone) { setReceptionValue('customerPhone', formatPhone(data.customerPhone)); filled.push('핸드폰'); }
    if (data.birthDate) { setReceptionValue('birthDate', data.birthDate.replace(/\D/g, '').slice(0, 8)); filled.push('생년월일'); }
    if (data.installAddress) { setReceptionValue('installAddress', data.installAddress); filled.push('설치주소'); }

    if (data.telecom) {
      const telecom = data.telecom.toUpperCase().replace(/\s/g, '');
      let carrier = '';
      if (/SKT|SK텔레콤|에스케이/.test(telecom)) carrier = 'SKT';
      else if (/LGU?\+?|LG유플러스|유플러스/.test(telecom)) carrier = 'LGU+';
      else if (/KT|케이티/.test(telecom)) carrier = 'KT';
      $$('input[name="telecomCarrier"]').forEach((radio) => { radio.checked = radio.value === carrier; });
      $('#telecomMvno').checked = /알뜰|MVNO/.test(telecom);
      const trigger = $$('input[name="telecomCarrier"]').find((radio) => radio.checked) || $('#telecomMvno');
      trigger?.dispatchEvent(new Event('change', { bubbles: true }));
      filled.push('통신사');
    }

    const numberDigits = (data.paymentNumber || '').replace(/\D/g, '');
    const paymentHint = `${data.payMethod || ''} ${data.company || ''}`;
    const isCard = /카드|신용/.test(paymentHint) || (!data.payMethod && numberDigits.length === 16);
    const isAccount = /은행|계좌|이체/.test(paymentHint) || (!!numberDigits && !isCard);
    const payValue = isCard ? '신용카드' : (isAccount ? '계좌이체' : '');
    if (payValue) {
      const radio = document.querySelector(`input[name="payMethod"][value="${payValue}"]`);
      if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); filled.push('결제방식'); }
    }

    if (data.company && payValue === '계좌이체') {
      const bankAliases = { 국민: 'KB국민은행', 농협: 'NH농협은행', 기업: 'IBK기업은행', 신한: '신한은행', 우리: '우리은행', 하나: '하나은행', 카카오: '카카오뱅크', 케이: '케이뱅크', 토스: '토스뱅크' };
      if (!selectMatchingOption($('#bankName'), data.company, bankAliases)) {
        $('#bankName').value = '__custom__';
        $('#bankName').dispatchEvent(new Event('change', { bubbles: true }));
        setReceptionValue('bankNameCustom', data.company);
      }
      filled.push('은행명');
    } else if (data.company && payValue === '신용카드') {
      const cardAliases = { 국민: 'KB국민카드', 농협: 'NH농협카드', 기업: 'IBK기업카드', 신한: '신한카드', 삼성: '삼성카드', 현대: '현대카드', 롯데: '롯데카드', 우리: '우리카드', 하나: '하나카드', 씨티: '씨티카드', 카카오: '카카오뱅크카드', 토스: '토스뱅크카드' };
      if (selectMatchingOption($('#cardCompany'), data.company, cardAliases)) filled.push('카드사');
    }
    if (numberDigits && payValue === '계좌이체') { setReceptionValue('accountNumber', numberDigits); filled.push('계좌번호'); }
    if (numberDigits && payValue === '신용카드') { setReceptionValue('cardNumber', formatCard(numberDigits)); filled.push('카드번호'); }

    if (data.installDate) {
      pastedInstallNote = `설치 희망일: ${data.installDate}`;
      syncOtherDiscount();
      filled.push('설치 희망일→비고');
    }
    syncLinkedHolderNames();
    clearReceptionFieldValidation();
    if (resultEl) {
      resultEl.style.display = 'block';
      resultEl.className = 'paste-reception-result ' + (filled.length ? 'success' : 'error');
      resultEl.textContent = filled.length ? `자동 입력 완료: ${filled.join(', ')}` : '인식된 항목이 없습니다. 각 줄의 항목명 뒤에 내용을 입력했는지 확인하세요.';
    }
    showToast(filled.length ? `${filled.length}개 항목을 자동 입력했습니다.` : '인식된 항목이 없습니다.', filled.length ? 'success' : 'error');
  }

  function validateForm(data) {
    const errors = validateReceptionFields(true);
    if (!data.gender) errors.push('성별을 선택하세요.');
    if (!data.payMethod) errors.push('결제 방식을 선택하세요.');
    if (data.payMethod === '계좌이체' && data.accountHolder !== data.customerName?.trim()) {
      errors.push('예금주는 고객명과 동일해야 합니다.');
    }
    if (data.payMethod === '신용카드' && data.cardHolder !== data.customerName?.trim()) {
      errors.push('카드소유주는 고객명과 동일해야 합니다.');
    }
    if (data.telecom === '알뜰폰') errors.push('알뜰폰은 통신망(SKT·KT·LGU+)도 함께 선택하세요.');
    // 제품: productsJson 우선, 없으면 productName 폴백
    const cartProducts = data.productsJson ? (() => { try { return JSON.parse(data.productsJson); } catch { return []; } })() : [];
    if (cartProducts.length === 0 && !data.productName?.trim()) errors.push('제품을 1개 이상 추가하세요.');
    return errors;
  }

  function bindForm() {
    $('#sendReceptionTemplateBtn')?.addEventListener('click', sendReceptionRequestTemplate);
    $('#parseReceptionBtn')?.addEventListener('click', applyReceptionPaste);
    $('#receptionPasteText')?.addEventListener('paste', () => {
      setTimeout(applyReceptionPaste, 0);
    });
    $('#customerPhone').addEventListener('input', (e) => {
      e.target.value = formatPhone(e.target.value);
    });
    $('#cardNumber').addEventListener('input', (e) => {
      e.target.value = formatCard(e.target.value);
    });

    // 성함 입력 시 예금주/카드소유주 자동 입력
    $('#customerName').addEventListener('input', (e) => {
      syncLinkedHolderNames();
    });

    // 통신사 라디오 + 알뜰폰 체크박스 연동
    function updateTelecomValue() {
      const mvno = $('#telecomMvno');
      const checked = $$('input[name="telecomCarrier"]').find((r) => r.checked);
      const hiddenVal = $('#telecomValue');
      if (!hiddenVal) return;
      const carrier = checked ? checked.value : '';
      const isMvno = mvno && mvno.checked;
      // 안내 문구 표시
      const note = $('#telecomMvnoNote');
      if (note) note.style.display = isMvno ? 'block' : 'none';
      if (carrier && isMvno) {
        hiddenVal.value = carrier + ' 알뜰폰';
      } else if (carrier) {
        hiddenVal.value = carrier;
      } else if (isMvno) {
        hiddenVal.value = '알뜰폰';
      } else {
        hiddenVal.value = '';
      }
    }
    $$('input[name="telecomCarrier"]').forEach((radio) => {
      radio.addEventListener('change', updateTelecomValue);
    });
    $('#telecomMvno')?.addEventListener('change', updateTelecomValue);

    function updateBankNameInput() {
      const isCustom = $('#bankName').value === '__custom__';
      const customGroup = $('#bankNameCustomGroup');
      const customInput = $('#bankNameCustom');
      customGroup.style.display = isCustom ? 'block' : 'none';
      customInput.required = isCustom;
      if (isCustom) {
        requestAnimationFrame(() => customInput.focus());
      } else {
        customInput.value = '';
      }
    }
    $('#bankName').addEventListener('change', updateBankNameInput);

    Object.keys(receptionFieldLabels).forEach((id) => {
      const field = $(`#${id}`);
      if (!field) return;
      field.addEventListener('input', () => setReceptionFieldValidation(id, false, true));
      field.addEventListener('change', () => setReceptionFieldValidation(id));
      field.addEventListener('blur', () => setReceptionFieldValidation(id));
    });

    $$('input[name="payMethod"]').forEach((radio) => {
      radio.addEventListener('change', (e) => {
        const val = e.target.value;
        $('#accountFields').style.display = val === '계좌이체' ? 'block' : 'none';
        $('#cardFields').style.display = val === '신용카드' ? 'block' : 'none';
        if (val === '계좌이체') {
          ['bankName','accountHolder','accountNumber'].forEach((id) => $(`#${id}`).setAttribute('required','required'));
          ['cardCompany','cardHolder','cardNumber','cardExpiry'].forEach((id) => $(`#${id}`).removeAttribute('required'));
        } else {
          ['cardCompany','cardHolder','cardNumber','cardExpiry'].forEach((id) => $(`#${id}`).setAttribute('required','required'));
          ['bankName','accountHolder','accountNumber'].forEach((id) => $(`#${id}`).removeAttribute('required'));
        }
        updateBankNameInput();
        syncLinkedHolderNames();
        clearReceptionFieldValidation();
      });
    });
    $('#resetBtn').addEventListener('click', () => {
      if (!confirm('입력된 내용을 모두 초기화할까요?')) return;
      $('#rentalForm').reset();
      pastedInstallNote = '';
      if ($('#receptionPasteText')) $('#receptionPasteText').value = '';
      if ($('#pasteReceptionResult')) $('#pasteReceptionResult').style.display = 'none';
      clearReceptionFieldValidation();
      syncLinkedHolderNames();
      updateBankNameInput();
      $('#accountFields').style.display = 'none';
      $('#cardFields').style.display = 'none';
      if ($('#telecomValue')) $('#telecomValue').value = '';
      if ($('#telecomMvno')) $('#telecomMvno').checked = false;
      const note = $('#telecomMvnoNote');
      if (note) note.style.display = 'none';
      // 제품 검색 초기화
      const si = $('#productSearchInput');
      if (si) si.value = '';
      clearProductDetail();
      hideSelectedBadge();
      const pd = $('#productDetailRow');
      if (pd) pd.style.display = 'none';
      hideFormMsg();
      showToast('폼이 초기화되었습니다.', 'info');
    });
    $('#rentalForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideFormMsg();
      syncLinkedHolderNames();
      const data = readForm();
      const errors = validateForm(data);
      if (errors.length > 0) {
        showFormMsg(errors.join('<br>'), 'error');
        showToast('입력 항목을 확인하세요.', 'error');
        return;
      }
      const submitBtn = e.target.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      submitBtn.textContent = '저장 중...';
      try {
        const rec = await saveRecord(data);
        $('#rentalForm').reset();
        pastedInstallNote = '';
        if ($('#receptionPasteText')) $('#receptionPasteText').value = '';
        if ($('#pasteReceptionResult')) $('#pasteReceptionResult').style.display = 'none';
        clearReceptionFieldValidation();
        syncLinkedHolderNames();
        updateBankNameInput();
        $('#accountFields').style.display = 'none';
        $('#cardFields').style.display = 'none';
        if ($('#telecomValue')) $('#telecomValue').value = '';
        if ($('#telecomMvno')) $('#telecomMvno').checked = false;
        const noteEl = $('#telecomMvnoNote');
        if (noteEl) noteEl.style.display = 'none';
        clearProductDetail();
        const where = '';
        showFormMsg(`✅ 접수가 저장되었습니다.<br><button type="button" class="btn btn-kakao" id="afterSaveKakaoBtn" style="margin-top:10px;">📨 카톡으로 공유하기</button>`, 'success');
        showToast('저장되었습니다!', 'success');
        // 저장 후 카톡 버튼 바인딩
        const kakaoBtn = $('#afterSaveKakaoBtn');
        if (kakaoBtn) {
          const savedText = buildKakaoText(rec, { includeSensitive: true });
          kakaoBtn.addEventListener('click', async () => {
            await shareViaKakao(savedText);
          });
        }
      } catch (err) {
        console.error(err);
        showFormMsg('저장 실패: ' + (err.message || err), 'error');
        showToast('저장 실패', 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = '저장하기';
      }
    });
  }

  function showFormMsg(html, type = 'info') {
    const el = $('#formMsg');
    el.className = 'form-msg ' + type;
    el.innerHTML = html;
    el.style.display = 'block';
  }
  function hideFormMsg() {
    $('#formMsg').style.display = 'none';
  }

  // ===== Kakao / Clipboard =====
  function buildKakaoText(r, { includeSensitive = true } = {}) {
    const lines = [];
    lines.push('📋 코웨이 렌탈 접수 내역');
    lines.push('──────────────');
    lines.push('👤 [고객 정보]');
    lines.push(`성함: ${r.customerName}`);
    lines.push(`핸드폰: ${r.customerPhone}${r.telecom ? ' (' + r.telecom + ')' : ''}`);
    // 생년월일 6자리 + 성별코드 (남자=1, 여자=2)
    const bdRaw = String(r.birthDate || '').replace(/\D/g, '');
    const bd6 = bdRaw.length >= 8 ? bdRaw.slice(2, 8) : bdRaw.slice(0, 6);
    const genderCode = r.gender === '여자' ? '2' : '1';
    lines.push(`주민번호앞자리: ${bd6}-${genderCode}`);
    lines.push(`설치주소: ${r.installAddress}`);
    lines.push('');
    lines.push('💳 [결제 정보]');
    lines.push(`결제방식: ${r.payMethod}`);
    if (r.payMethod === '계좌이체') {
      lines.push(`은행명: ${r.bankName}`);
      lines.push(`예금주: ${r.accountHolder}`);
      lines.push(`계좌번호: ${includeSensitive ? r.accountNumber : maskAccountNumber(r.accountNumber)}`);
    } else {
      lines.push(`카드사: ${r.cardCompany}`);
      lines.push(`카드소유주: ${r.cardHolder}`);
      lines.push(`카드번호: ${includeSensitive ? r.cardNumber : maskCardNumber(r.cardNumber)}`);
      lines.push(`유효기간: ${formatCardExpiry(r.cardExpiry)}`);
    }
    lines.push('');
    lines.push('🧺 [제품 정보]');
    // 다중 제품 지원
    const products = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
    if (products.length > 1) {
      products.forEach((p, i) => {
        if (i > 0) lines.push('');
        lines.push(`[${i + 1}] ${p.title} (${p.model || ''})`);
        lines.push(`    ${p.contractTerm} / ${p.manageType} / ${Number(p.rentalFee).toLocaleString()}원${p.note ? ' / 📝' + p.note : (p.promo ? ' / 🎁' + p.promo : '')}`);
      });
      const total = products.reduce((s, p) => s + (Number(p.rentalFee) || 0), 0);
      lines.push('');
      lines.push(`합계 월 렌탈료: ${total.toLocaleString()}원`);
    } else {
      lines.push(`제품명: ${r.productName}`);
      lines.push(`모델명: ${r.productModel}`);
      lines.push(`약정기간: ${r.contractTerm}`);
      lines.push(`관리방식: ${r.manageType}`);
      if (r.rentalFee) lines.push(`월 렌탈료: ${formatFee(r.rentalFee)}`);
    }
    if (r.otherDiscount?.trim()) lines.push(`기타할인/비고: ${r.otherDiscount.trim()}`);
    lines.push('');
    lines.push('──────────────');
    lines.push(`접수일: ${formatDate(r.createdAt)}`);
    lines.push('✅ 위의 모든 정보는 한사람 명의로 일치합니다.');
    return lines.join('\n');
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); document.body.removeChild(ta); return true; }
      catch (e) { document.body.removeChild(ta); return false; }
    }
  }

  async function shareViaKakao(text) {
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return true;
      } catch (e) {
        if (e && e.name === 'AbortError') return false;
      }
    }
    const ok = await copyToClipboard(text);
    if (ok) showToast('내용이 복사되었습니다. 카톡에 붙여넣으세요.', 'info', 3000);
    return ok;
  }

  const CUSTOMER_MESSAGE_STEPS = [
    {
      title: '✅ 접수 직후',
      text: '✅ 렌탈 접수가 완료되었습니다~\n\n잠시 후\n📱 핸드폰 본인인증 문자가 오면 인증 부탁드립니다.\n\n인증 후\n📝 전자계약서가 오면 싸인 부탁드립니다~^^',
    },
    {
      title: '📝 전자계약서 발송 시',
      text: '📝 전자계약서를 보내드리겠습니다~\n\n내용 확인 후 싸인 부탁드립니다~ 😊',
    },
    {
      title: '📦 제품 설치 후',
      text: '고객님~ 😊\n\n📦 제품 설치 후 설치 사진을 찍어 보내주세요.\n사진 확인 후 다음 날까지 입금해드리겠습니다~ 💰',
    },
  ];

  function renderCustomerMessages() {
    const list = $('#customerMessageList');
    if (!list) return;
    list.innerHTML = CUSTOMER_MESSAGE_STEPS.map((step, index) => `
      <div class="customer-message-item">
        <div class="customer-message-step">${index + 1}</div>
        <div class="customer-message-content">
          <strong>${escapeHtml(step.title)}</strong>
          <div class="customer-message-text">${escapeHtml(step.text).replace(/\n/g, '<br>')}</div>
          <button type="button" class="btn btn-primary customer-message-send" data-message-step="${index}">문자로 보내기</button>
        </div>
      </div>`).join('');
  }

  function openCustomerMessages() {
    if (!state.currentDetail) return;
    const recipient = $('#customerMessageRecipient');
    if (recipient) recipient.textContent = `${state.currentDetail.customerName || '고객'} · ${state.currentDetail.customerPhone || '전화번호 없음'}`;
    renderCustomerMessages();
    $('#customerMessageModal').style.display = 'flex';
  }

  function closeCustomerMessages() {
    $('#customerMessageModal').style.display = 'none';
  }

  async function sendCustomerMessage(stepIndex) {
    const record = state.currentDetail;
    const step = CUSTOMER_MESSAGE_STEPS[stepIndex];
    if (!record || !step) return;
    const phone = String(record.customerPhone || '').replace(/\D/g, '');
    if (!phone) {
      showToast('고객 핸드폰 번호가 없습니다.', 'error');
      return;
    }
    const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const isMobile = isAppleMobile || /Android/i.test(navigator.userAgent);
    if (isMobile) {
      const separator = isAppleMobile ? '&' : '?';
      window.location.href = `sms:${phone}${separator}body=${encodeURIComponent(step.text)}`;
      showToast(`${stepIndex + 1}단계 문자 앱을 열었습니다.`, 'success');
      return;
    }
    const copied = await copyToClipboard(step.text);
    showToast(copied ? `${stepIndex + 1}단계 문구가 복사되었습니다.` : '문구 복사에 실패했습니다.', copied ? 'success' : 'error');
  }

  // ===== List Rendering =====
  function renderList() {
    const container = $('#listContainer');
    let list = state.records.filter((r) => Boolean(r.isHidden) === state.showHiddenRecords);
    const title = $('#listTitle');
    const hiddenButton = $('#hiddenRecordsBtn');
    if (title) title.textContent = state.showHiddenRecords ? '🗄️ 보관 접수 목록' : '접수 목록';
    if (hiddenButton) {
      hiddenButton.textContent = state.showHiddenRecords ? '← 일반 목록' : '🗄️ 보관 목록';
      hiddenButton.classList.toggle('active', state.showHiddenRecords);
    }

    // 텍스트 검색 (이름, 전화번호, 제품명, 모델명, 주소, 담당자)
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase().trim();
      const qNum = q.replace(/\D/g, '');
      list = list.filter((r) => {
        if ((r.customerName || '').toLowerCase().includes(q)) return true;
        if (qNum && (r.customerPhone || '').replace(/\D/g, '').includes(qNum)) return true;
        if ((r.productName || '').toLowerCase().includes(q)) return true;
        if ((r.productModel || '').toLowerCase().includes(q)) return true;
        if ((r.installAddress || '').toLowerCase().includes(q)) return true;
        if ((r.managerName || '').toLowerCase().includes(q)) return true;
        // productsJson 내 모든 제품 검색
        if (r.productsJson) {
          try {
            const prods = JSON.parse(r.productsJson);
            if (prods.some((p) => (p.title || '').toLowerCase().includes(q) || (p.model || '').toLowerCase().includes(q))) return true;
          } catch {}
        }
        return false;
      });
    }

    // 월 필터
    if (state.monthFilter) {
      list = list.filter((r) => {
        if (!r.createdAt) return false;
        const d = new Date(r.createdAt);
        const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        return ym === state.monthFilter;
      });
    }

    // 담당자 필터
    if (state.managerFilter) {
      list = list.filter((r) => (r.managerName || '') === state.managerFilter);
    }

    // 건수 표시
    const countEl = $('#listCount');
    if (countEl) {
      countEl.textContent = list.length > 0 ? `${state.showHiddenRecords ? '보관 접수 ' : ''}총 ${list.length}건` : '';
    }

    if (list.length === 0) {
      container.innerHTML = `<p class="empty-msg">${(state.searchQuery || state.monthFilter) ? '검색 결과가 없습니다.' : (state.showHiddenRecords ? '보관된 접수가 없습니다.' : '아직 저장된 접수가 없습니다.')}</p>`;
      return;
    }
    container.innerHTML = list.map((r) => {
      const fee = r.rentalFee ? formatFee(r.rentalFee) : '-';
      return `
        <div class="record-card${r.paymentCompleted ? ' payment-completed' : ''}" data-id="${r.id}">
          <div class="record-head">
            <div>
              <span class="record-title">${escapeHtml(r.customerName)} · ${escapeHtml(r.customerPhone)}</span>
              ${r.managerName ? `<span class="badge badge-manager">👤 ${escapeHtml(r.managerName)}</span>` : ''}
            </div>
            <div class="record-head-actions">
              <span class="record-date">${formatDate(r.createdAt)}</span>
              <button type="button" class="payment-complete-btn${r.paymentCompleted ? ' completed' : ''}" data-action="payment-complete" aria-pressed="${r.paymentCompleted ? 'true' : 'false'}">
                ${r.paymentCompleted ? '완료 취소' : '입금완료'}
              </button>
              <button type="button" class="record-hide-btn${r.isHidden ? ' restore' : ''}" data-action="record-hidden">
                ${r.isHidden ? '보관 해제' : '보관'}
              </button>
            </div>
          </div>
          <div class="record-meta">
            ${(() => {
              const prods = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
              if (prods.length > 1) {
                return prods.map((p) => `<div><span>제품</span>${escapeHtml(p.title)} (${escapeHtml(p.model)}) · ${escapeHtml(p.contractTerm)} · ${Number(p.rentalFee).toLocaleString()}원</div>`).join('');
              }
              return `<div><span>제품</span>${escapeHtml(r.productName)} (${escapeHtml(r.productModel)})</div>
                      <div><span>약정/관리</span>${escapeHtml(r.contractTerm)} / ${escapeHtml(r.manageType)}</div>
                      <div><span>월 렌탈료</span>${fee}</div>`;
            })()}
            <div><span>주소</span>${escapeHtml(r.installAddress || '')}</div>
          </div>
          ${r.paymentCompleted ? '<div class="payment-complete-stamp" aria-label="입금완료">입금완료</div>' : ''}
        </div>`;
    }).join('');
  }

  // 월 필터 옵션 갱신
  function refreshMonthFilter() {
    const sel = $('#monthFilter');
    if (!sel) return;
    const months = new Set();
    state.records.forEach((r) => {
      if (!r.createdAt) return;
      const d = new Date(r.createdAt);
      months.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    });
    const sorted = [...months].sort().reverse();
    const current = sel.value;
    const now = new Date();
    const thisYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    sel.innerHTML = '<option value="">전체</option>' +
      sorted.map((m) => {
        const [y, mo] = m.split('-');
        return `<option value="${m}">${y}년 ${parseInt(mo, 10)}월</option>`;
      }).join('');
    if (current && months.has(current)) {
      sel.value = current;
    } else if (months.has(thisYM)) {
      sel.value = thisYM;
      state.monthFilter = thisYM;
    }
  }

  // 담당자 필터 옵션 갱신 (접수 목록 탭)
  function refreshManagerFilter() {
    const sel = $('#managerFilter');
    if (!sel) return;
    const managers = [...new Set(
      state.records.map((r) => r.managerName || '').filter(Boolean)
    )].sort();
    const current = sel.value;
    sel.innerHTML = '<option value="">전체 담당자</option>' +
      managers.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    if (current && managers.includes(current)) sel.value = current;
  }

  // ===== Detail Modal =====
  function openDetail(id) {
    const r = state.records.find((x) => x.id === id);
    if (!r) return;
    state.currentDetail = r;
    $('#modalTitle').textContent = `${r.customerName}님 접수 상세`;

    const payRows = r.payMethod === '계좌이체'
      ? `<div class="d-label">은행명</div><div class="d-value">${escapeHtml(r.bankName || '')}</div>
         <div class="d-label">예금주</div><div class="d-value">${escapeHtml(r.accountHolder || '')}</div>
         <div class="d-label">계좌번호</div><div class="d-value">${escapeHtml(r.accountNumber || '')}</div>`
      : `<div class="d-label">카드사</div><div class="d-value">${escapeHtml(r.cardCompany || '')}</div>
         <div class="d-label">카드소유주</div><div class="d-value">${escapeHtml(r.cardHolder || '')}</div>
         <div class="d-label">카드번호</div><div class="d-value">${escapeHtml(r.cardNumber || '')}</div>
         <div class="d-label">유효기간</div><div class="d-value">${escapeHtml(formatCardExpiry(r.cardExpiry))}</div>`;

    $('#modalBody').innerHTML = `
      <div class="detail-section">
        <h4>👤 고객 정보</h4>
        <div class="detail-grid">
          <div class="d-label">담당자</div><div class="d-value">${escapeHtml(r.managerName || '-')}</div>
          <div class="d-label">성함</div><div class="d-value">${escapeHtml(r.customerName)}</div>
          <div class="d-label">핸드폰</div><div class="d-value">${escapeHtml(r.customerPhone)}</div>
          ${r.telecom ? `<div class="d-label">통신사</div><div class="d-value">${escapeHtml(r.telecom)}</div>` : ''}
          <div class="d-label">생년월일</div><div class="d-value">${escapeHtml(formatBirthday(r.birthDate))}</div>
          <div class="d-label">성별</div><div class="d-value">${escapeHtml(r.gender || '')}</div>
          <div class="d-label">설치주소</div><div class="d-value">${escapeHtml(r.installAddress || '')}</div>
        </div>
      </div>
      <div class="detail-section">
        <h4>💳 결제 정보 (${escapeHtml(r.payMethod || '')})</h4>
        <div class="detail-grid">${payRows}</div>
      </div>
      <div class="detail-section">
        <h4>🧺 제품 정보</h4>
        ${(() => {
          const products = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
          if (products.length > 1) {
            const total = products.reduce((s, p) => s + (Number(p.rentalFee) || 0), 0);
            const totalFee133 = products.reduce((s, p) => s + (Number(p.fee133) || 0), 0);
            return `<div class="multi-product-list">
              ${products.map((p, i) => `
                <div class="multi-product-item">
                  <span class="multi-product-num">${i + 1}</span>
                  <div class="multi-product-info">
                    <div class="multi-product-title">${escapeHtml(p.title)} <small>${escapeHtml(p.model || '')}</small></div>
                    <div class="multi-product-meta">${escapeHtml(p.contractTerm)} · ${escapeHtml(p.manageType)} · <strong>${Number(p.rentalFee).toLocaleString()}원</strong>${p.note ? ' · 📝 ' + escapeHtml(p.note) : (p.promo ? ' · 🎁 ' + escapeHtml(p.promo) : '')}${p.fee133 ? ' <span class="fee133-badge">💰 ' + Number(p.fee133).toLocaleString() + '</span>' : ''}</div>
                  </div>
                </div>`).join('')}
              <div class="multi-product-total">합계 월 렌탈료: <strong>${total.toLocaleString()}원</strong>${totalFee133 ? ' <span class="fee133-badge">💰 ' + totalFee133.toLocaleString() + '</span>' : ''}</div>
            </div>
            <div class="detail-grid">
              <div class="d-label">기타 할인/비고</div><div class="d-value">${escapeHtml(r.otherDiscount || '-').replace(/\n/g, '<br>')}</div>
            </div>`;
          } else {
            return `<div class="detail-grid">
              <div class="d-label">제품명</div><div class="d-value">${escapeHtml(r.productName)}</div>
              <div class="d-label">모델명</div><div class="d-value">${escapeHtml(r.productModel)}</div>
              <div class="d-label">약정기간</div><div class="d-value">${escapeHtml(r.contractTerm || '')}</div>
              <div class="d-label">관리방식</div><div class="d-value">${escapeHtml(r.manageType || '')}</div>
              <div class="d-label">월 렌탈료</div><div class="d-value">${escapeHtml(formatFee(r.rentalFee))}${(products[0]?.fee133 || r.fee133) ? ' <span class="fee133-badge">💰 ' + Number(products[0]?.fee133 || r.fee133).toLocaleString() + '</span>' : ''}</div>
              <div class="d-label">기타 할인/비고</div><div class="d-value">${escapeHtml(r.otherDiscount || '-').replace(/\n/g, '<br>')}</div>
            </div>`;
          }
        })()}
      </div>
      <div class="detail-section">
        <h4>📋 접수</h4>
        <div class="detail-grid">
          <div class="d-label">담당자</div><div class="d-value">${escapeHtml(r.managerName || '-')}</div>
          <div class="d-label">접수일시</div><div class="d-value">${escapeHtml(formatDate(r.createdAt))}</div>
        </div>
      </div>`;
    $('#detailModal').style.display = 'flex';
  }

  function closeDetail() {
    $('#detailModal').style.display = 'none';
    state.currentDetail = null;
  }

  // ===== DB 관리 탭 =====
  function updateDbStats() {
    const el = $('#dbStats');
    if (!el) return;

    const now = new Date();
    const thisYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastYM = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, '0')}`;

    const total = state.records.length;

    // 이번 달 / 지난 달 접수
    const thisMonthRecs = state.records.filter((r) => {
      if (!r.createdAt) return false;
      const d = new Date(r.createdAt);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` === thisYM;
    });
    const lastMonthRecs = state.records.filter((r) => {
      if (!r.createdAt) return false;
      const d = new Date(r.createdAt);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` === lastYM;
    });
    const thisMonthCount = thisMonthRecs.length;
    const lastMonthCount = lastMonthRecs.length;

    // 제품 대수 계산
    function countProducts(recs) {
      return recs.reduce((sum, r) => {
        const prods = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
        return sum + (prods.length > 0 ? prods.length : 1);
      }, 0);
    }
    const thisMonthProducts = countProducts(thisMonthRecs);
    const lastMonthProducts = countProducts(lastMonthRecs);

    const monthDiff = thisMonthCount - lastMonthCount;
    const monthDiffHtml = monthDiff > 0
      ? `<span class="stat-trend up">▲ ${monthDiff}</span>`
      : monthDiff < 0
        ? `<span class="stat-trend down">▼ ${Math.abs(monthDiff)}</span>`
        : `<span class="stat-trend flat">— 동일</span>`;

    // 담당자별 이번 달 실적 (접수 건수 + 제품 대수)
    const managerStats = {};
    thisMonthRecs.forEach((r) => {
      const m = r.managerName || '미지정';
      if (!managerStats[m]) managerStats[m] = { count: 0, products: 0 };
      managerStats[m].count += 1;
      const prods = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
      managerStats[m].products += (prods.length > 0 ? prods.length : 1);
    });
    const managerRows = Object.entries(managerStats)
      .sort((a, b) => b[1].products - a[1].products)
      .map(([name, s]) => `<div class="stat-rank-row"><span>${escapeHtml(name)}</span><span class="stat-rank-num">${s.count}건 / ${s.products}대</span></div>`)
      .join('') || '<div class="stat-rank-row empty">접수 없음</div>';

    // 품목별 렌탈 수 (productName 앞 키워드 추출)
    const categoryKeywords = [
      { key: '정수기', label: '정수기 💧' },
      { key: '비데', label: '비데 🚽' },
      { key: '공기청정기', label: '공기청정기 🌬️' },
      { key: '매트리스', label: '매트리스 🛏️' },
      { key: '연수기', label: '연수기 🫧' },
      { key: '제습기', label: '제습기 💨' },
      { key: '안마의자', label: '안마의자 💆' },
    ];
    const categoryStats = {};
    let totalProducts = 0;
    state.records.forEach((r) => {
      // productsJson에서 전체 제품 풀어서 카운트
      const prods = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
      const productNames = prods.length > 0
        ? prods.map((p) => (p.title || '').toLowerCase())
        : [(r.productName || '').toLowerCase()];
      productNames.forEach((name) => {
        if (!name) return;
        totalProducts++;
        let matched = false;
        for (const { key, label } of categoryKeywords) {
          if (name.includes(key)) {
            categoryStats[label] = (categoryStats[label] || 0) + 1;
            matched = true;
            break;
          }
        }
        if (!matched) {
          categoryStats['기타'] = (categoryStats['기타'] || 0) + 1;
        }
      });
    });
    const categoryRows = Object.entries(categoryStats)
      .sort((a, b) => b[1] - a[1])
      .map(([label, cnt]) => {
        const pct = totalProducts > 0 ? Math.round((cnt / totalProducts) * 100) : 0;
        return `
          <div class="stat-bar-row">
            <span class="stat-bar-label">${label}</span>
            <div class="stat-bar-wrap">
              <div class="stat-bar-fill" style="width:${pct}%"></div>
            </div>
            <span class="stat-bar-num">${cnt}건</span>
          </div>`;
      }).join('') || '<div class="stat-rank-row empty">데이터 없음</div>';

    el.innerHTML = `
      <div class="stat-card">
        <div class="stat-num">${total}</div>
        <div class="stat-label">총 누적 접수</div>
      </div>
      <div class="stat-card">
        <div class="stat-num">${thisMonthCount}건 / ${thisMonthProducts}대 ${monthDiffHtml}</div>
        <div class="stat-label">이번 달 접수</div>
        <div class="stat-sub">지난달 ${lastMonthCount}건 / ${lastMonthProducts}대</div>
      </div>
      <div class="stat-card stat-card-wide">
        <div class="stat-label-top">👤 이번 달 담당자별 실적</div>
        <div class="stat-rank">${managerRows}</div>
      </div>
      <div class="stat-card stat-card-wide">
        <div class="stat-label-top">📦 품목별 누적 접수</div>
        <div class="stat-bars">${categoryRows}</div>
      </div>`;

    // dbConnectionStatus 제거됨 (HTML에서 삭제)
  }

  function renderDbTable() {
    const tbody = $('#dbTableBody');
    if (!tbody) return;
    let list = state.records.slice();

    // 텍스트 검색 - 이름, 전화번호, 제품명, 모델명, 주소, 담당자 전부
    const q = ($('#dbSearchInput')?.value || '').toLowerCase().trim();
    if (q) {
      const qNum = q.replace(/\D/g, '');
      list = list.filter((r) => {
        if ((r.customerName || '').toLowerCase().includes(q)) return true;
        if (qNum && (r.customerPhone || '').replace(/\D/g, '').includes(qNum)) return true;
        if ((r.productName || '').toLowerCase().includes(q)) return true;
        if ((r.productModel || '').toLowerCase().includes(q)) return true;
        if ((r.installAddress || '').toLowerCase().includes(q)) return true;
        if ((r.managerName || '').toLowerCase().includes(q)) return true;
        // productsJson 내 모든 제품 검색
        if (r.productsJson) {
          try {
            const prods = JSON.parse(r.productsJson);
            if (prods.some((p) => (p.title || '').toLowerCase().includes(q) || (p.model || '').toLowerCase().includes(q))) return true;
          } catch {}
        }
        return false;
      });
    }

    // 월 필터
    const mf = ($('#dbMonthFilter')?.value || '');
    if (mf) {
      list = list.filter((r) => {
        if (!r.createdAt) return false;
        const d = new Date(r.createdAt);
        const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        return ym === mf;
      });
    }

    // 담당자 필터
    const dmf = ($('#dbManagerFilter')?.value || '');
    if (dmf) {
      list = list.filter((r) => (r.managerName || '') === dmf);
    }

    // 건수 표시
    const countEl = $('#dbCount');
    if (countEl) countEl.textContent = list.length > 0 ? `총 ${list.length}건` : '';

    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#6b7280;padding:24px;">데이터가 없습니다.</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((r, i) => `
      <tr class="db-row" onclick="window._viewRecord('${r.id}')">
        <td data-label="#">${i + 1}</td>
        <td data-label="성함"><strong>${escapeHtml(r.customerName)}</strong></td>
        <td data-label="핸드폰">${escapeHtml(r.customerPhone)}</td>
        <td data-label="제품">${(() => {
          const prods = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
          if (prods.length > 1) {
            return prods.map((p) => `<div style="padding:3px 0;border-bottom:1px dashed #e8eaf0;"><strong>${escapeHtml(p.title)}</strong> <small style="color:#6b7280">${escapeHtml(p.model)}</small><br><small style="color:#6b7280">${escapeHtml(p.contractTerm)} · ${escapeHtml(p.manageType)} · ${Number(p.rentalFee).toLocaleString()}원</small></div>`).join('');
          }
          return `${escapeHtml(r.productName)}<br><small style="color:#6b7280">${escapeHtml(r.productModel)}</small>`;
        })()}</td>
        <td data-label="담당자"><span class="badge badge-manager">${escapeHtml(r.managerName || '-')}</span></td>
        <td data-label="렌탈료">${(() => {
          const prods = r.productsJson ? (() => { try { return JSON.parse(r.productsJson); } catch { return []; } })() : [];
          if (prods.length > 1) {
            const total = prods.reduce((s, p) => s + (Number(p.rentalFee) || 0), 0);
            return formatFee(total);
          }
          return r.rentalFee ? formatFee(r.rentalFee) : '-';
        })()}</td>
        <td data-label="관리" onclick="event.stopPropagation()">
          <div style="display:flex;gap:6px;justify-content:center;">
            <button class="btn btn-sm btn-outline" onclick="window._viewRecord('${r.id}')">상세</button>
            <button class="btn btn-sm btn-danger" onclick="window._deleteFromDb('${r.id}','${escapeHtml(r.customerName)}')">삭제</button>
          </div>
        </td>
      </tr>`).join('');
  }

  // DB 탭 월 필터 옵션 갱신
  function refreshDbMonthFilter() {
    const sel = $('#dbMonthFilter');
    if (!sel) return;
    const months = new Set();
    state.records.forEach((r) => {
      if (!r.createdAt) return;
      const d = new Date(r.createdAt);
      months.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    });
    const sorted = [...months].sort().reverse();
    const current = sel.value;
    // 당월 기본값
    const now = new Date();
    const thisYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    sel.innerHTML = '<option value="">전체</option>' +
      sorted.map((m) => {
        const [y, mo] = m.split('-');
        return `<option value="${m}">${y}년 ${parseInt(mo, 10)}월</option>`;
      }).join('');
    // 기존 선택 유지, 없으면 당월 기본 선택
    if (current && months.has(current)) {
      sel.value = current;
    } else if (months.has(thisYM)) {
      sel.value = thisYM;
    }
  }

  // DB 탭 담당자 필터 옵션 갱신
  function refreshDbManagerFilter() {
    const sel = $('#dbManagerFilter');
    if (!sel) return;
    const managers = [...new Set(
      state.records.map((r) => r.managerName || '').filter(Boolean)
    )].sort();
    const current = sel.value;
    sel.innerHTML = '<option value="">전체 담당자</option>' +
      managers.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    if (current && managers.includes(current)) sel.value = current;
  }

  // Global handlers for inline onclick in table
  window._viewRecord = (id) => {
    openDetail(id);
  };
  window._deleteFromDb = async (id, name) => {
    const pw = prompt(`"${name}" 접수를 삭제하려면 비밀번호를 입력하세요.`);
    if (pw === null) return;
    if (pw !== 'comfreec') { showToast('비밀번호가 틀렸습니다.', 'error'); return; }
    if (!confirm(`"${name}" 접수를 삭제할까요?`)) return;
    try {
      await deleteRecord(id);
      showToast('삭제되었습니다.', 'success');
    } catch (e) {
      showToast('삭제 실패: ' + e.message, 'error');
    }
  };

  function bindDbTab() {
    $('#dbSearchInput')?.addEventListener('input', () => renderDbTable());
    $('#dbMonthFilter')?.addEventListener('change', () => renderDbTable());
    $('#dbManagerFilter')?.addEventListener('change', () => renderDbTable());

    $('#exportJsonBtn')?.addEventListener('click', () => {
      const data = { exportedAt: new Date().toISOString(), version: 2, records: state.records };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chogpan-records-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('JSON 파일로 내보냈습니다.', 'success');
    });

    $('#importJsonBtn')?.addEventListener('click', () => $('#importFile').click());
    $('#importFile')?.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const text = await f.text();
        const obj = JSON.parse(text);
        const list = Array.isArray(obj) ? obj : (obj.records || []);
        if (!Array.isArray(list) || list.length === 0) { alert('가져올 레코드가 없습니다.'); return; }
        if (!confirm(`${list.length}건을 가져옵니다. Firestore에 업로드됩니다. 계속할까요?`)) return;
        let added = 0;
        const existingIds = new Set(state.records.map((r) => r.id));
        for (const r of list) {
          if (!r.id) r.id = uid();
          if (!r.createdAt) r.createdAt = Date.now();
          if (existingIds.has(r.id)) continue;
          if (state.fbEnabled) {
            await fbAdd(r);
          } else {
            state.records.unshift(r);
          }
          added++;
        }
        if (!state.fbEnabled) { saveLocalRecords(); renderList(); }
        showToast(`${added}건 추가 완료`, 'success');
      } catch (err) {
        alert('가져오기 실패: ' + (err.message || err));
      }
    });

    $('#clearAllBtn')?.addEventListener('click', async () => {
      if (!confirm('⚠️ Firestore DB의 모든 접수 데이터를 삭제할까요?\n이 작업은 되돌릴 수 없습니다.')) return;
      if (!confirm('정말로 전체 삭제하시겠습니까?')) return;
      if (!state.fbEnabled) {
        state.records = [];
        saveLocalRecords();
        renderList();
        showToast('로컬 데이터 삭제됨', 'success');
        return;
      }
      try {
        const snap = await state.fbDb.collection('rentalReceipts').get();
        const batch = state.fbDb.batch();
        snap.forEach((doc) => batch.delete(doc.ref));
        await batch.commit();
        showToast('전체 삭제 완료', 'success');
      } catch (e) {
        showToast('삭제 실패: ' + e.message, 'error');
      }
    });
  }

  // ===== 제품 카탈로그 UI (장바구니) =====
  let productCart = []; // 선택된 제품 목록
  let currentCartItem = null; // 현재 선택 중인 제품

  function syncOtherDiscount() {
    const notes = productCart.map((p) => p.note || p.promo || '').filter(Boolean);
    $('#otherDiscount').value = [pastedInstallNote, ...notes].filter(Boolean).join(' / ');
  }

  function buildProductSelect() { updateProductCountInfo(); }

  function updateProductCountInfo() {
    const el = $('#productCountInfo');
    if (el) el.textContent = `현재 등록된 제품 옵션: ${state.products.length}개`;
  }

  function renderCartItems() {
    const list = $('#cartItems');
    const wrap = $('#productCartList');
    if (!list || !wrap) return;
    if (productCart.length === 0) {
      wrap.style.display = 'none';
      // hidden 필드 초기화
      $('#productName').value = '';
      $('#productModel').value = '';
      $('#contractTerm').value = '';
      $('#manageType').value = '';
      $('#rentalFee').value = '';
      $('#productsJson').value = '';
      syncOtherDiscount();
      return;
    }
    wrap.style.display = 'block';
    list.innerHTML = productCart.map((item, i) => `
      <li class="cart-item">
        <div class="cart-item-info">
          <span class="cart-item-title">${escapeHtml(item.title)}</span>
          <span class="cart-item-sub">${escapeHtml(item.model)} · ${escapeHtml(item.manageType)} · ${escapeHtml(item.contractTerm)} · ${Number(item.rentalFee).toLocaleString()}원${item.note ? ' · 📝 ' + escapeHtml(item.note) : (item.promo ? ' · 🎁 ' + escapeHtml(item.promo) : '')}${item.fee133 ? ' <span class="fee133-badge">💰 ' + Number(item.fee133).toLocaleString() + '</span>' : ''}</span>
        </div>
        <button type="button" class="btn-cart-remove" onclick="window._removeCartItem(${i})">✕</button>
      </li>`).join('');
    // hidden 필드: 첫 번째 제품 기준 + 전체 JSON
    const first = productCart[0];
    $('#productName').value = first.title;
    $('#productModel').value = first.model || '';
    $('#contractTerm').value = first.contractTerm || '';
    $('#manageType').value = first.manageType || '';
    $('#rentalFee').value = first.rentalFee || '';
    $('#productsJson').value = JSON.stringify(productCart);
    // otherDiscount: 제품별 비고를 합산
    syncOtherDiscount();
  }

  window._removeCartItem = (i) => {
    productCart.splice(i, 1);
    renderCartItems();
  };

  function bindProductSelect() {
    const searchInput = $('#productSearchInput');
    const dropdown = $('#productDropdown');
    if (!searchInput || !dropdown) return;

    searchInput.addEventListener('input', () => {
      const q = searchInput.value.trim().toLowerCase();
      currentCartItem = null;
      hideSelectedBadge();
      $('#productDetailRow').style.display = 'none';
      $('#productAddRow').style.display = 'none';

      if (!q) { dropdown.style.display = 'none'; return; }

      const seen = new Set();
      const matches = [];
      const qWords = q.split(/\s+/).filter(Boolean);
      // 관리방식/약정 키워드가 포함된 검색이면 개별 옵션으로 표시
      const hasDetailQuery = qWords.some((w) => ['방문', '토탈', '스페셜', '베이직', '서비스', '자가', '셀프', '3년', '5년', '7년', '9년'].some((k) => k.includes(w) || w.includes(k)));
      state.products.forEach((p) => {
        const key = hasDetailQuery
          ? p.title + '|' + p.model + '|' + p.manageType + '|' + p.contractTerm
          : p.title + '|' + p.model;
        if (seen.has(key)) return;
        const combined = [p.title, p.model, p.manageType, p.contractTerm, p.manageCycle, p.promo].filter(Boolean).join(' ').toLowerCase();
        const isMatch = qWords.every((w) => combined.includes(w));
        if (isMatch) {
          seen.add(key); matches.push(p);
        }
      });
      matches.sort((a, b) => a.title.localeCompare(b.title));

      if (matches.length === 0) {
        dropdown.innerHTML = '<div class="pd-item pd-empty">검색 결과 없음</div>';
        dropdown.style.display = 'block';
        return;
      }
      dropdown.innerHTML = matches.slice(0, 40).map((p) => {
        const hlRegex = new RegExp(`(${qWords.map(escapeRegex).join('|')})`, 'gi');
        const ht = p.title.replace(hlRegex, '<mark>$1</mark>');
        const hm = (p.model || '').replace(hlRegex, '<mark>$1</mark>');
        const extra = [p.manageType, p.contractTerm, p.promo].filter(Boolean).join(' · ');
        const he = extra ? extra.replace(hlRegex, '<mark>$1</mark>') : '';
        return `<div class="pd-item" data-title="${escapeHtml(p.title)}">
          <div class="pd-title">${ht}</div><div class="pd-model">${hm}${he ? ' <span class="pd-extra">' + he + '</span>' : ''}</div></div>`;
      }).join('');
      dropdown.style.display = 'block';
    });

    dropdown.addEventListener('click', (e) => {
      const item = e.target.closest('.pd-item[data-title]');
      if (!item) return;
      const title = item.dataset.title;
      searchInput.value = '';
      dropdown.style.display = 'none';
      onProductTitleSelected(title);
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#productSearchWrap')) dropdown.style.display = 'none';
    });

    $('#clearProductBtn')?.addEventListener('click', () => {
      currentCartItem = null;
      searchInput.value = '';
      hideSelectedBadge();
      $('#productDetailRow').style.display = 'none';
      $('#productAddRow').style.display = 'none';
      if ($('#productNote')) $('#productNote').value = '';
    });

    $('#productManageType')?.addEventListener('change', () => {
      const mt = $('#productManageType').value;
      if (!currentCartItem || !mt) return;
      const matched = state.products.filter((p) => p.title === currentCartItem.title && p.manageType === mt);
      $('#productContract').innerHTML = '<option value="">-- 선택 --</option>' +
        [...new Set(matched.map((p) => p.contractTerm))].map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      $('#productAddRow').style.display = 'none';
    });

    $('#productContract')?.addEventListener('change', () => {
      const mt = $('#productManageType').value;
      const contract = $('#productContract').value;
      if (!currentCartItem || !mt || !contract) return;
      const item = state.products.find((p) =>
        p.title === currentCartItem.title && p.manageType === mt && p.contractTerm === contract
      );
      if (!item) return;
      currentCartItem = { ...item };
      // 프로모션을 제품 비고 입력란에 자동 입력
      const noteEl = $('#productNote');
      if (noteEl) noteEl.value = item.promo || '';

      showSelectedBadge(currentCartItem);
      $('#productAddRow').style.display = 'block';
    });

    // 추가 버튼
    $('#addCartBtn')?.addEventListener('click', () => {
      if (!currentCartItem) return;
      const note = ($('#productNote')?.value || '').trim();
      const item = { ...currentCartItem };
      // 자동 기입된 프로모션을 사용자가 지우면, 해당 제품에서는 프로모션도 제거한다.
      item.note = note;
      if (!note) item.promo = '';
      productCart.push(item);
      renderCartItems();

      // 초기화 후 다음 제품 바로 선택 가능
      currentCartItem = null;
      searchInput.value = '';
      hideSelectedBadge();
      $('#productDetailRow').style.display = 'none';
      $('#productAddRow').style.display = 'none';
      if ($('#productNote')) $('#productNote').value = '';
      $('#productManageType').innerHTML = '<option value="">-- 선택 --</option>';
      $('#productContract').innerHTML = '<option value="">-- 선택 --</option>';
      showToast('제품이 추가되었습니다.', 'success', 1500);
    });

    // 수동 제품 추가
    $('#addManualCartBtn')?.addEventListener('click', () => {
      const title = ($('#manualTitle')?.value || '').trim();
      const model = ($('#manualModel')?.value || '').trim();
      const manageType = ($('#manualManageType')?.value || '').trim();
      const contractTerm = ($('#manualContract')?.value || '').trim();
      const rentalFee = parseInt($('#manualFee')?.value || '0', 10);
      const fee133 = parseInt($('#manualFee133')?.value || '0', 10);
      const note = ($('#manualNote')?.value || '').trim();
      if (!title) { showToast('제품명을 입력하세요.', 'error'); return; }
      if (!rentalFee) { showToast('렌탈료를 입력하세요.', 'error'); return; }
      productCart.push({ title, model, manageType, contractTerm, rentalFee, fee133, promo: '', note });
      renderCartItems();
      // 폼 초기화
      $('#manualTitle').value = '';
      $('#manualModel').value = '';
      $('#manualManageType').value = '';
      $('#manualContract').value = '';
      $('#manualFee').value = '';
      $('#manualFee133').value = '';
      $('#manualNote').value = '';
      showToast('수동 제품이 추가되었습니다.', 'success', 1500);
    });

    // 수동입력 폼 외부 터치 시 닫기
    const manualDetails = document.querySelector('.manual-product-details');
    if (manualDetails) {
      document.addEventListener('click', (e) => {
        if (manualDetails.open && !manualDetails.contains(e.target)) {
          manualDetails.open = false;
        }
      });
    }
  }

  function onProductTitleSelected(title) {
    const matched = state.products.filter((p) => p.title === title);
    if (!matched.length) return;
    currentCartItem = { title, model: matched[0]?.model || '' };
    const manageTypes = [...new Set(matched.map((p) => p.manageType))];
    $('#productManageType').innerHTML = '<option value="">-- 선택 --</option>' +
      manageTypes.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    $('#productContract').innerHTML = '<option value="">-- 선택 --</option>';
    $('#productDetailRow').style.display = 'grid';
    $('#productAddRow').style.display = 'none';
    const badge = $('#selectedProductBadge');
    const info = $('#selectedProductInfo');
    if (badge && info) {
      info.textContent = `${title}  (${matched[0]?.model || ''})`;
      badge.style.display = 'flex';
    }
  }

  function showSelectedBadge(item) {
    const badge = $('#selectedProductBadge');
    const info = $('#selectedProductInfo');
    if (!badge || !info) return;
    let text = `${item.title}  ${item.model}  |  ${item.manageType}  |  ${item.contractTerm}  |  ${Number(item.rentalFee).toLocaleString()}원`;
    if (item.promo && item.promo.trim()) text += `  |  🎁 ${item.promo}`;
    info.textContent = text;
    // fee133 살짝 표시 (나만 보는 수수료)
    let feeEl = badge.querySelector('.badge-fee133');
    if (!feeEl) {
      feeEl = document.createElement('span');
      feeEl.className = 'badge-fee133';
      badge.appendChild(feeEl);
    }
    feeEl.textContent = item.fee133 ? `💰 ${Number(item.fee133).toLocaleString()}` : '';
    badge.style.display = 'flex';
  }

  function hideSelectedBadge() {
    const badge = $('#selectedProductBadge');
    if (badge) badge.style.display = 'none';
  }

  function clearProductDetail() {
    productCart = [];
    currentCartItem = null;
    $('#productName').value = '';
    $('#productModel').value = '';
    $('#rentalFee').value = '';
    $('#manageType').value = '';
    $('#contractTerm').value = '';
    $('#productsJson').value = '';
    $('#productDetailRow').style.display = 'none';
    $('#productAddRow').style.display = 'none';
    const pf = $('#productFields');
    if (pf) pf.style.display = 'none';
    if ($('#productManageType')) $('#productManageType').innerHTML = '<option value="">-- 선택 --</option>';
    if ($('#productContract')) $('#productContract').innerHTML = '<option value="">-- 선택 --</option>';
    hideSelectedBadge();
    renderCartItems();
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // ===== 수정 모달 =====
  let editProductCart = [];

  function recordProductsForEdit(record) {
    if (record.productsJson) {
      try {
        const products = JSON.parse(record.productsJson);
        if (Array.isArray(products) && products.length > 0) return products.map((p) => ({ ...p }));
      } catch { /* 기존 단일 제품 필드로 폴백 */ }
    }
    if (!record.productName) return [];
    return [{
      title: record.productName || '',
      model: record.productModel || '',
      contractTerm: record.contractTerm || '',
      manageType: record.manageType || '',
      rentalFee: Number(record.rentalFee) || 0,
      fee133: Number(record.fee133) || 0,
      promo: '',
      note: record.otherDiscount || '',
    }];
  }

  function renderEditProducts() {
    const list = $('#editProductsList');
    if (!list) return;
    if (editProductCart.length === 0) {
      list.innerHTML = '<p class="empty-msg">제품을 1개 이상 추가하세요.</p>';
      return;
    }
    list.innerHTML = editProductCart.map((p, i) => `
      <div class="edit-product-item" data-index="${i}">
        <div class="edit-product-item-header">
          <span>제품 ${i + 1}</span>
          <button type="button" class="btn-cart-remove edit-product-remove">삭제</button>
        </div>
        <div class="edit-product-grid">
          <input class="edit-product-field" data-field="title" value="${escapeHtml(p.title || '')}" placeholder="제품명">
          <input class="edit-product-field" data-field="model" value="${escapeHtml(p.model || '')}" placeholder="모델명">
          <input class="edit-product-field" data-field="manageType" value="${escapeHtml(p.manageType || '')}" placeholder="관리 방식">
          <input class="edit-product-field" data-field="contractTerm" value="${escapeHtml(p.contractTerm || '')}" placeholder="약정 기간">
          <input class="edit-product-field" data-field="rentalFee" type="number" min="0" value="${Number(p.rentalFee) || ''}" placeholder="월 렌탈료">
          <input class="edit-product-field" data-field="fee133" type="number" min="0" value="${Number(p.fee133) || ''}" placeholder="13.3 제외 수수료">
          <input class="edit-product-field edit-product-wide" data-field="note" value="${escapeHtml(p.note || p.promo || '')}" placeholder="할인 / 비고">
        </div>
      </div>`).join('');
  }

  function openEdit(id) {
    const r = state.records.find((x) => x.id === id);
    if (!r) return;

    // 필드 채우기
    $('#edit_customerName').value = r.customerName || '';
    $('#edit_customerPhone').value = r.customerPhone || '';
    // 통신사 파싱: "SKT 알뜰폰" → carrier=SKT, mvno=true
    const telecomVal = r.telecom || '';
    const isMvno = telecomVal.includes('알뜰폰');
    const carrier = telecomVal.replace(' 알뜰폰', '').trim();
    $$('input[name="edit_telecomCarrier"]').forEach((el) => { el.checked = el.value === carrier; });
    const editMvno = $('#edit_telecomMvno');
    if (editMvno) editMvno.checked = isMvno;
    $('#edit_telecom').value = telecomVal;
    $('#edit_birthDate').value = r.birthDate || '';
    document.querySelectorAll('input[name="edit_gender"]').forEach((el) => {
      el.checked = el.value === r.gender;
    });
    $('#edit_installAddress').value = r.installAddress || '';
    editProductCart = recordProductsForEdit(r);
    renderEditProducts();
    $('#edit_managerName').value = r.managerName || '';
    $('#edit_otherDiscount').value = r.otherDiscount || '';

    // 결제방식
    document.querySelectorAll('input[name="edit_payMethod"]').forEach((el) => {
      el.checked = el.value === r.payMethod;
    });
    const isCard = r.payMethod === '신용카드';
    $('#edit_accountFields').style.display = isCard ? 'none' : 'block';
    $('#edit_cardFields').style.display = isCard ? 'block' : 'none';

    if (!isCard) {
      $('#edit_bankName').value = r.bankName || '';
      $('#edit_accountHolder').value = r.accountHolder || '';
      $('#edit_accountNumber').value = r.accountNumber || '';
    } else {
      $('#edit_cardCompany').value = r.cardCompany || '';
      $('#edit_cardHolder').value = r.cardHolder || '';
      $('#edit_cardNumber').value = r.cardNumber || '';
      $('#edit_cardExpiry').value = r.cardExpiry || '';
    }

    $('#editModal').dataset.editId = id;
    $('#editModal').style.display = 'flex';
  }

  function closeEdit() {
    $('#editModal').style.display = 'none';
  }

  function bindEditModal() {
    $('#closeEditBtn')?.addEventListener('click', closeEdit);
    $('#cancelEditBtn')?.addEventListener('click', closeEdit);
    $('#editModalOverlay')?.addEventListener('click', closeEdit);
    $('#addEditProductBtn')?.addEventListener('click', () => {
      editProductCart.push({ title: '', model: '', manageType: '', contractTerm: '', rentalFee: 0, fee133: 0, promo: '', note: '' });
      renderEditProducts();
      $('#editProductsList .edit-product-item:last-child input')?.focus();
    });
    $('#editProductsList')?.addEventListener('input', (e) => {
      const field = e.target.closest('.edit-product-field');
      const item = e.target.closest('.edit-product-item');
      if (!field || !item) return;
      const index = Number(item.dataset.index);
      if (!editProductCart[index]) return;
      const key = field.dataset.field;
      editProductCart[index][key] = (key === 'rentalFee' || key === 'fee133') ? (Number(field.value) || 0) : field.value;
      if (key === 'note') {
        editProductCart[index].promo = '';
        $('#edit_otherDiscount').value = editProductCart.map((p) => p.note || p.promo || '').filter(Boolean).join(' / ');
      }
    });
    $('#editProductsList')?.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('.edit-product-remove');
      if (!removeBtn) return;
      const item = removeBtn.closest('.edit-product-item');
      editProductCart.splice(Number(item.dataset.index), 1);
      renderEditProducts();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('#editModal').style.display === 'flex') closeEdit();
    });

    // 수정 모달 통신사 연동
    function updateEditTelecom() {
      const checked = $$('input[name="edit_telecomCarrier"]').find((r) => r.checked);
      const mvno = $('#edit_telecomMvno');
      const hidden = $('#edit_telecom');
      if (!hidden) return;
      const carrier = checked ? checked.value : '';
      const isMvno = mvno && mvno.checked;
      if (carrier && isMvno) hidden.value = carrier + ' 알뜰폰';
      else if (carrier) hidden.value = carrier;
      else if (isMvno) hidden.value = '알뜰폰';
      else hidden.value = '';
    }
    $$('input[name="edit_telecomCarrier"]').forEach((r) => r.addEventListener('change', updateEditTelecom));
    $('#edit_telecomMvno')?.addEventListener('change', updateEditTelecom);

    // 결제방식 라디오 변경
    document.querySelectorAll('input[name="edit_payMethod"]').forEach((el) => {
      el.addEventListener('change', (e) => {
        const isCard = e.target.value === '신용카드';
        $('#edit_accountFields').style.display = isCard ? 'none' : 'block';
        $('#edit_cardFields').style.display = isCard ? 'block' : 'none';
      });
    });

    // 저장
    $('#saveEditBtn')?.addEventListener('click', async () => {
      const id = $('#editModal').dataset.editId;
      if (!id) return;
      const idx = state.records.findIndex((r) => r.id === id);
      if (idx < 0) return;

      const payMethod = document.querySelector('input[name="edit_payMethod"]:checked')?.value || '';
      const gender = document.querySelector('input[name="edit_gender"]:checked')?.value || '';

      const products = editProductCart
        .map((p) => ({ ...p, title: (p.title || '').trim(), model: (p.model || '').trim(), manageType: (p.manageType || '').trim(), contractTerm: (p.contractTerm || '').trim(), note: (p.note || '').trim(), rentalFee: Number(p.rentalFee) || 0, fee133: Number(p.fee133) || 0 }))
        .filter((p) => p.title);
      if (products.length === 0) { showToast('제품을 1개 이상 입력하세요.', 'error'); return; }
      if (products.some((p) => !p.rentalFee)) { showToast('모든 제품의 월 렌탈료를 입력하세요.', 'error'); return; }
      const firstProduct = products[0];

      const updates = {
        customerName: $('#edit_customerName').value.trim(),
        customerPhone: $('#edit_customerPhone').value.trim(),
        telecom: $('#edit_telecom').value,
        birthDate: $('#edit_birthDate').value,
        gender,
        installAddress: $('#edit_installAddress').value.trim(),
        productName: firstProduct.title,
        productModel: firstProduct.model,
        contractTerm: firstProduct.contractTerm,
        manageType: firstProduct.manageType,
        rentalFee: firstProduct.rentalFee,
        fee133: firstProduct.fee133,
        productsJson: JSON.stringify(products),
        managerName: $('#edit_managerName').value.trim(),
        otherDiscount: $('#edit_otherDiscount').value.trim(),
        payMethod,
        updatedAt: Date.now(),
      };

      if (payMethod === '계좌이체') {
        updates.bankName = $('#edit_bankName').value.trim();
        updates.accountHolder = $('#edit_accountHolder').value.trim();
        updates.accountNumber = $('#edit_accountNumber').value.trim();
        updates.cardCompany = ''; updates.cardHolder = ''; updates.cardNumber = ''; updates.cardExpiry = '';
      } else if (payMethod === '신용카드') {
        updates.cardCompany = $('#edit_cardCompany').value.trim();
        updates.cardHolder = $('#edit_cardHolder').value.trim();
        updates.cardNumber = $('#edit_cardNumber').value.trim();
        updates.cardExpiry = $('#edit_cardExpiry').value;
        updates.bankName = ''; updates.accountHolder = ''; updates.accountNumber = '';
      }

      try {
        $('#saveEditBtn').disabled = true;
        $('#saveEditBtn').textContent = '저장 중...';
        if (state.fbEnabled) {
          await fbUpdate(id, updates);
        } else {
          Object.assign(state.records[idx], updates);
          saveLocalRecords();
          renderList();
        }
        closeEdit();
        closeDetail();
        showToast('수정되었습니다.', 'success');
      } catch (e) {
        showToast('수정 실패: ' + e.message, 'error');
      } finally {
        $('#saveEditBtn').disabled = false;
        $('#saveEditBtn').textContent = '💾 저장';
      }
    });
  }
  function renderManagerList() {
    const ul = $('#managerList');
    if (!ul) return;
    if (state.managers.length === 0) {
      ul.innerHTML = '<li class="manager-empty">등록된 담당자가 없습니다.</li>';
      return;
    }
    ul.innerHTML = state.managers.map((m) => `
      <li class="manager-item">
        <span>${escapeHtml(m)}</span>
        <button class="btn btn-sm btn-danger" onclick="window._deleteManager('${escapeHtml(m)}')">삭제</button>
      </li>`).join('');
  }
  window._deleteManager = async (name) => {
    if (!confirm(`"${name}" 담당자를 삭제할까요?`)) return;
    try {
      await fbDeleteManager(name);
      renderManagerList();
      refreshManagerSelect();
      showToast('담당자가 삭제되었습니다.', 'info');
    } catch (e) {
      showToast('삭제 실패: ' + e.message, 'error');
    }
  };

  function bindSettings() {
    const addBtn = $('#addManagerBtn');
    const input = $('#newManagerInput');
    if (!addBtn || !input) return;

    // ===== 담당자별 입금요청 정보 =====
    renderPayReqList();

    $('#savePayReqAddBtn')?.addEventListener('click', async () => {
      const btn = $('#savePayReqAddBtn');
      const managerName = $('#payReqAddName').value.trim();
      if (!managerName) { showToast('담당자 이름을 입력하세요.', 'error'); return; }
      const data = {
        managerName,
        phone:   $('#payReqAddPhone').value.trim(),
        ssn:     $('#payReqAddSSN').value.trim(),
        bank:    $('#payReqAddBank').value.trim(),
        account: $('#payReqAddAccount').value.trim(),
      };
      const editId = btn.dataset.editId || '';
      if (editId) data.id = editId;
      btn.disabled = true;
      btn.textContent = '저장 중...';
      try {
        await fbSavePaymentInfo(data);
        // 폼 초기화
        $('#payReqAddName').value = '';
        $('#payReqAddPhone').value = '';
        $('#payReqAddSSN').value = '';
        $('#payReqAddBank').value = '';
        $('#payReqAddAccount').value = '';
        delete btn.dataset.editId;
        btn.textContent = '＋ 등록';
        renderPayReqList();
        showToast(editId ? '수정되었습니다.' : '등록되었습니다.', 'success');
      } catch (e) {
        console.error('입금요청 저장 실패:', e);
        showToast('저장 실패: ' + (e.message || e), 'error', 5000);
        btn.textContent = editId ? '💾 수정 저장' : '＋ 등록';
      } finally {
        btn.disabled = false;
      }
    });

    // ===== 엑셀/CSV 업로드 =====
    $('#uploadCsvBtn')?.addEventListener('click', () => $('#csvFile').click());
    $('#csvFile')?.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      const statusEl = $('#productUploadStatus');
      try {
        if (statusEl) { statusEl.className = 'form-msg info'; statusEl.textContent = '파일 파싱 중...'; statusEl.style.display = 'block'; }

        const products = await parseProductFile(f);

        if (products.length === 0) {
          if (statusEl) { statusEl.className = 'form-msg error'; statusEl.textContent = '유효한 데이터가 없습니다. 코웨이 탭이 있는 엑셀 파일인지 확인하세요.'; }
          return;
        }
        if (!confirm(`${products.length}개 제품을 업로드합니다.\n기존 목록이 전체 교체됩니다. 계속할까요?`)) { if (statusEl) statusEl.style.display = 'none'; return; }
        if (statusEl) statusEl.textContent = `업로드 중... (${products.length}개)`;
        await uploadProductsToFirestore(products);
        if (statusEl) { statusEl.className = 'form-msg success'; statusEl.textContent = `✅ ${products.length}개 제품 업로드 완료`; }
        showToast(`제품 ${products.length}개 업로드 완료`, 'success');
      } catch (err) {
        if (statusEl) { statusEl.className = 'form-msg error'; statusEl.textContent = '업로드 실패: ' + (err.message || err); }
        showToast('업로드 실패', 'error');
      }
    });

    $('#downloadCsvTemplateBtn')?.addEventListener('click', () => {
      const header = '타이틀,모델명,관리구분,약정명,관리주기,총렌탈기간,렌탈료,13.3제외\n';
      const sample = '코웨이 아이콘 정수기2 (냉정),CP-7211N_V2,방문관리,3년약정,4개월관리,60개월,35900,303638\n';
      const blob = new Blob(['\uFEFF' + header + sample], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'coway-products-template.csv';
      document.body.appendChild(a); a.click();
      document.body.removeChild(a); URL.revokeObjectURL(url);
    });

    // ===== 담당자 추가 =====
    const doAdd = async () => {
      const name = input.value.trim();
      if (!name) { showToast('담당자 이름을 입력하세요.', 'error'); return; }
      if (state.managers.includes(name)) { showToast('이미 등록된 담당자입니다.', 'error'); return; }
      try {
        addBtn.disabled = true;
        await fbAddManager(name);
        renderManagerList();
        refreshManagerSelect();
        input.value = '';
        showToast(`"${name}" 담당자가 추가되었습니다.`, 'success');
      } catch (e) {
        showToast('추가 실패: ' + e.message, 'error');
      } finally {
        addBtn.disabled = false;
      }
    };

    addBtn.addEventListener('click', doAdd);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
  }

  // ===== Tabs =====
  const SETTINGS_PW = 'comfreec';

  function bindTabs() {
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;

        // 설정 탭 비밀번호 확인 (매번)
        if (tab === 'settings') {
          const pw = prompt('설정 비밀번호를 입력하세요.');
          if (pw === null) return;
          if (pw !== SETTINGS_PW) {
            showToast('비밀번호가 틀렸습니다.', 'error');
            return;
          }
        }

        if (tab !== 'list') state.showHiddenRecords = false;

        $$('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        $$('.tab-content').forEach((c) => c.classList.toggle('active', c.id === 'tab-' + tab));
        if (tab === 'list') { refreshMonthFilter(); refreshManagerFilter(); renderList(); }
        if (tab === 'db') { updateDbStats(); refreshDbMonthFilter(); refreshDbManagerFilter(); renderDbTable(); }
        if (tab === 'settings') {
          renderManagerList();
          loadPaymentInfosFromFirestore().then(() => renderPayReqList());
        }
      });
    });
  }

  // ===== List Tab =====
  function bindList() {
    $('#hiddenRecordsBtn')?.addEventListener('click', () => {
      if (state.showHiddenRecords) {
        state.showHiddenRecords = false;
        renderList();
        return;
      }
      const pw = prompt('보관 목록을 보려면 비밀번호를 입력하세요.');
      if (pw === null) return;
      if (pw !== SETTINGS_PW) {
        showToast('비밀번호가 틀렸습니다.', 'error');
        return;
      }
      state.showHiddenRecords = true;
      renderList();
    });
    $('#searchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderList();
    });
    $('#monthFilter')?.addEventListener('change', (e) => {
      state.monthFilter = e.target.value;
      renderList();
    });
    $('#managerFilter')?.addEventListener('change', (e) => {
      state.managerFilter = e.target.value;
      renderList();
    });
    $('#listContainer').addEventListener('click', async (e) => {
      const card = e.target.closest('.record-card');
      if (!card) return;
      const hiddenBtn = e.target.closest('[data-action="record-hidden"]');
      if (hiddenBtn) {
        e.stopPropagation();
        const record = state.records.find((r) => r.id === card.dataset.id);
        if (!record) return;
        const hidden = !record.isHidden;
        const pw = prompt(hidden ? '접수를 보관하려면 비밀번호를 입력하세요.' : '보관을 해제하려면 비밀번호를 입력하세요.');
        if (pw === null) return;
        if (pw !== SETTINGS_PW) {
          showToast('비밀번호가 틀렸습니다.', 'error');
          return;
        }
        if (!confirm(hidden ? `"${record.customerName || ''}" 접수를 보관할까요?` : `"${record.customerName || ''}" 접수를 일반 목록으로 복원할까요?`)) return;
        hiddenBtn.disabled = true;
        try {
          await setRecordHidden(record.id, hidden);
          showToast(hidden ? '접수를 보관했습니다.' : '일반 목록으로 복원했습니다.', 'success');
        } catch (err) {
          hiddenBtn.disabled = false;
          showToast('보관 상태 변경 실패: ' + (err.message || err), 'error');
        }
        return;
      }
      const paymentBtn = e.target.closest('[data-action="payment-complete"]');
      if (paymentBtn) {
        e.stopPropagation();
        const record = state.records.find((r) => r.id === card.dataset.id);
        if (!record) return;
        const completed = !record.paymentCompleted;
        const pw = prompt(completed ? '입금완료 처리 비밀번호를 입력하세요.' : '입금완료 취소 비밀번호를 입력하세요.');
        if (pw === null) return;
        if (pw !== SETTINGS_PW) {
          showToast('비밀번호가 틀렸습니다.', 'error');
          return;
        }
        if (!completed && !confirm('입금완료 처리를 취소할까요?')) return;
        paymentBtn.disabled = true;
        try {
          await setPaymentCompleted(record.id, completed);
          showToast(completed ? '입금완료 처리되었습니다.' : '입금완료가 취소되었습니다.', 'success');
        } catch (err) {
          paymentBtn.disabled = false;
          showToast('입금 상태 변경 실패: ' + (err.message || err), 'error');
        }
        return;
      }
      openDetail(card.dataset.id);
    });
  }

  // ===== Modal =====
  function bindModal() {
    $$('[data-close]').forEach((el) => el.addEventListener('click', closeDetail));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if ($('#customerMessageModal').style.display === 'flex') {
        closeCustomerMessages();
        return;
      }
      if ($('#detailModal').style.display === 'flex') closeDetail();
    });
    $('#copyAllBtn').addEventListener('click', async () => {
      if (!state.currentDetail) return;
      const ok = await copyToClipboard(buildKakaoText(state.currentDetail, { includeSensitive: true }));
      showToast(ok ? '전체 내용이 복사되었습니다.' : '복사 실패', ok ? 'success' : 'error');
    });
    $('#sendKakaoBtn').addEventListener('click', async () => {
      if (!state.currentDetail) return;
      await shareViaKakao(buildKakaoText(state.currentDetail, { includeSensitive: true }));
    });
    $('#customerMessageBtn')?.addEventListener('click', openCustomerMessages);
    $('#closeCustomerMessageBtn')?.addEventListener('click', closeCustomerMessages);
    $('#closeCustomerMessageFooterBtn')?.addEventListener('click', closeCustomerMessages);
    $('#customerMessageOverlay')?.addEventListener('click', closeCustomerMessages);
    $('#customerMessageList')?.addEventListener('click', async (e) => {
      const button = e.target.closest('[data-message-step]');
      if (!button) return;
      await sendCustomerMessage(Number(button.dataset.messageStep));
    });
    $('#payRequestBtn').addEventListener('click', async () => {
      if (!state.currentDetail) return;
      const text = buildPayRequestText(state.currentDetail);
      await shareViaKakao(text);
    });
    $('#editRecordBtn').addEventListener('click', () => {
      if (!state.currentDetail) return;
      const pw = prompt('수정하려면 비밀번호를 입력하세요.');
      if (pw === null) return;
      if (pw !== SETTINGS_PW) {
        showToast('비밀번호가 틀렸습니다.', 'error');
        return;
      }
      openEdit(state.currentDetail.id);
    });
    $('#deleteRecordBtn').addEventListener('click', async () => {
      if (!state.currentDetail) return;
      const pw = prompt('삭제하려면 비밀번호를 입력하세요.');
      if (pw === null) return;
      if (pw !== 'comfreec') { showToast('비밀번호가 틀렸습니다.', 'error'); return; }
      if (!confirm('이 접수를 삭제할까요?')) return;
      const id = state.currentDetail.id;
      try {
        await deleteRecord(id);
        closeDetail();
        showToast('삭제되었습니다.', 'success');
      } catch (e) {
        showToast('삭제 실패: ' + e.message, 'error');
      }
    });
  }

  // ===== Init =====
  async function init() {
    loadManagers();

    // Load local first for instant display
    state.records = loadLocalRecords();
    renderList();

    // Init Firebase
    const ok = initFirebase();
    if (ok) {
      startRealtimeSync();
    } else {
      showToast('Firestore 미연결 — 로컬 저장 모드', 'info', 3000);
    }

    bindTabs();
    bindForm();
    bindList();
    bindModal();
    bindDbTab();
    bindSettings();
    bindProductSelect();
    await loadProductsFromFirestore();
    await loadManagersFromFirestore();
    await loadPaymentInfosFromFirestore();
    bindEditModal();
    updateDbStats();
    refreshManagerSelect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

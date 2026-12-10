
/* 저장 직후 ~1분간 GitHub Pages 재빌드 전이라 옛 파일이 내려와요.
   이 기기에서 방금 저장한 data/*.json 은 사이트가 따라올 때까지(최대 5분) 저장한 내용을 대신 보여줘요. */
var FRESH = 'pdFresh:';
(function(){
  var of = window.fetch; if(!of) return;
  function mk(t){ return new Response(t, {status:200, headers:{'content-type':'application/json'}}); }
  window.fetch = function(input){
    var url = typeof input === 'string' ? input : ((input && input.url) || '');
    var m = url.match(/(data\/[^?#\/]+\.json)/);
    var args = arguments, self = this;
    if(!m || /^https?:\/\//.test(url) && url.indexOf(location.origin)!==0) return of.apply(self, args);   // GitHub API 등 외부 요청은 건드리지 않음
    var key = FRESH + m[1], ent = null;
    try{ ent = JSON.parse(localStorage.getItem(key) || 'null'); }catch(e){}
    if(!ent) return of.apply(self, args);
    if(Date.now() - ent.t > 5*60000){ try{ localStorage.removeItem(key); }catch(e){} return of.apply(self, args); }
    return of.apply(self, args).then(function(r){
      return r.clone().text().then(function(txt){
        if(r.ok && txt === ent.text){ try{ localStorage.removeItem(key); }catch(e){} return r; }
        return mk(ent.text);
      });
    }, function(){ return mk(ent.text); });
  };
})();
/* 관리자 편집 공용 모듈 (all.html / schedule.html / index.html 에서 공유)
 *  - 비밀번호는 서버로 보내지 않고, 이 기기에 AES-GCM으로 암호화해 둔 GitHub 토큰을 여는 데만 써요.
 *  - 저장은 GitHub API로 data/*.json 파일을 직접 수정(commit)해요. Claude와 무관하게 동작해요.
 */
window.PDAdmin = (function(){
  var GH = {owner:'HyeonsuGAMSUNG', repo:'pd-schedule', branch:'main'};
  var LS_KEY = 'pd_admin_v1';
  var S = {on:false, token:null, ip:null, shas:{}, dirty:{}, pending:[]};
  var opts = null;
  function getIp(){
    var ctrl = (typeof AbortController!=='undefined') ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function(){ ctrl.abort(); }, 4000) : null;
    return fetch('https://api.ipify.org?format=json', {cache:'no-store', signal: ctrl ? ctrl.signal : undefined})
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(j){ return j && j.ip ? j.ip : null; })
      .catch(function(){ return null; })
      .then(function(ip){ if(timer) clearTimeout(timer); return ip; });
  }

  function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  // ---------- 인코딩 / 암호화 ----------
  function b64e(str){
    var bytes = new TextEncoder().encode(str), bin = '';
    for(var i=0;i<bytes.length;i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function b64d(b64){
    var bin = atob(b64.replace(/\s/g,'')), bytes = new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function u8ToB64(u8){ var s=''; for(var i=0;i<u8.length;i++) s += String.fromCharCode(u8[i]); return btoa(s); }
  function b64ToU8(b){ var s=atob(b), u=new Uint8Array(s.length); for(var i=0;i<s.length;i++) u[i]=s.charCodeAt(i); return u; }
  var ITER_NEW = 600000;
  function deriveKey(pw, salt, iter){
    return crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']).then(function(km){
      return crypto.subtle.deriveKey({name:'PBKDF2', salt:salt, iterations:iter||250000, hash:'SHA-256'}, km, {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
    });
  }
  function encryptToken(token, pw){
    var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    return deriveKey(pw, salt, ITER_NEW).then(function(key){
      return crypto.subtle.encrypt({name:'AES-GCM', iv:iv}, key, new TextEncoder().encode(token));
    }).then(function(buf){ return {s:u8ToB64(salt), i:u8ToB64(iv), c:u8ToB64(new Uint8Array(buf)), n:ITER_NEW}; });
  }
  function decryptToken(blob, pw){
    return deriveKey(pw, b64ToU8(blob.s), blob.n).then(function(key){
      return crypto.subtle.decrypt({name:'AES-GCM', iv:b64ToU8(blob.i)}, key, b64ToU8(blob.c));
    }).then(function(buf){ return new TextDecoder().decode(buf); });
  }
  function getBlob(){ try{ var v = localStorage.getItem(LS_KEY); return v ? JSON.parse(v) : null; }catch(e){ return null; } }
  function setBlob(b){ try{ localStorage.setItem(LS_KEY, JSON.stringify(b)); return true; }catch(e){ return false; } }
  function clearBlob(){ try{ localStorage.removeItem(LS_KEY); }catch(e){} }

  var SHARED_PATH = 'data/admin.enc.json';
  function fetchRemoteBlob(){
    return fetch(SHARED_PATH+'?v='+Date.now(), {cache:'no-store'}).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
      return (j && j.s && j.i && j.c) ? j : null;
    }).catch(function(){ return null; });
  }
  function gh(path, o){
    o = o || {};
    var headers = {'Accept':'application/vnd.github+json', 'Authorization':'Bearer '+S.token};
    if(o.body) headers['Content-Type'] = 'application/json';
    return fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo+path, {method:o.method||'GET', headers:headers, body:o.body, cache:'no-store'});
  }

  // ---------- 토스트 / 모달 ----------
  function toast(msg){
    var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(function(){ if(t.parentNode) t.parentNode.removeChild(t); }, 4200);
  }
  function closeModal(){ var b = document.getElementById('modalBg'); if(b) b.parentNode.removeChild(b); }
  function openModal(html){
    closeModal();
    var bg = document.createElement('div'); bg.className = 'modal-bg'; bg.id = 'modalBg';
    bg.innerHTML = '<div class="modal" role="dialog">'+html+'</div>';
    bg.addEventListener('click', function(ev){ if(ev.target===bg) closeModal(); });
    document.body.appendChild(bg);
    return bg.firstChild;
  }

  // ---------- 파일 읽기 / 저장 ----------
  function fetchFile(path, key){
    return gh('/contents/'+path+'?ref='+GH.branch).then(function(r){
      if(!r.ok) throw new Error(path+' 읽기 실패 ('+r.status+')');
      return r.json();
    }).then(function(j){ S.shas[key] = j.sha; return JSON.parse(b64d(j.content)); });
  }
  function loadPacks(ids){
    return Promise.all(ids.map(function(id){
      return fetchFile('data/'+id+'.json', id).then(function(ev){ return {id:id, events:ev}; });
    }));
  }
  function serialize(arr){
    var a = arr.slice().sort(function(x,y){
      if(x.date!==y.date) return x.date<y.date?-1:1;
      var tx = x.time||'', ty = y.time||''; return tx<ty?-1:(tx>ty?1:0);
    });
    if(!a.length) return '[]\n';
    return '[\n'+a.map(function(e){ return JSON.stringify(e); }).join(',\n')+'\n]\n';
  }
  function putFile(path, text, sha, message){
    var body = {message:message, content:b64e(text), branch:GH.branch};
    if(sha) body.sha = sha;
    return gh('/contents/'+path, {method:'PUT', body:JSON.stringify(body)}).then(function(r){
      if(r.status===409 || r.status===422) throw new Error('다른 곳에서 먼저 일정이 바뀌었어요. [되돌리기]로 최신 일정을 다시 불러온 뒤 다시 편집해 주세요.');
      if(r.status===401 || r.status===403) throw new Error('토큰 권한이 없거나 만료됐어요. 나가기 후 관리자 설정을 새 토큰으로 다시 해 주세요.');
      if(!r.ok) throw new Error('저장 실패 ('+r.status+')');
      try{ localStorage.setItem(FRESH+path, JSON.stringify({t:Date.now(), text:text})); }catch(e){}
      return r.json();
    });
  }

  // ---------- 인증 ----------
  function showAuth(){
    if(!window.crypto || !crypto.subtle){ toast('이 브라우저에서는 관리자 기능을 쓸 수 없어요 (https 필요)'); return; }
    var local = getBlob();
    if(local){ showAuth2(local, false); return; }
    fetchRemoteBlob().then(function(rb){ showAuth2(rb, true); });
  }
  function showAuth2(blob, fromRemote){
    if(blob){
      var m = openModal('<h3>관리자 잠금 해제</h3>'
        + '<div class="hint" style="margin-top:0">저장할 때 접속 IP·기기 종류(모바일/PC, OS, 브라우저)가 기록(변경 이력)에 자동으로 남아요. 공용 비밀번호를 아는 다른 사람이 써도 누가 언제 뭘 고쳤는지 구분하기 위해서예요.</div>'
        + '<label>비밀번호<input type="password" id="admPw" autocomplete="current-password"></label>'
        + '<div class="err" id="admErr" style="display:none"></div>'
        + '<div class="btns"><button type="button" id="admCancel">취소</button><button type="button" class="pri" id="admOk">열기</button></div>'
        + '<div class="hint"><a href="#" id="admReset">이 기기의 관리자 설정 지우기</a></div>');
      var pw = m.querySelector('#admPw');
      var go = function(){
        var err = m.querySelector('#admErr'); err.style.display = 'none';
        decryptToken(blob, pw.value).then(function(tok){
          if(fromRemote) setBlob(blob);
          return getIp().then(function(ip){ S.ip = ip; enter(tok); });
        }).catch(function(){
          err.textContent = '비밀번호가 맞지 않아요.'; err.style.display = 'block';
        });
      };
      pw.focus();
      m.querySelector('#admOk').addEventListener('click', go);
      pw.addEventListener('keydown', function(e){ if(e.key==='Enter') go(); });
      m.querySelector('#admCancel').addEventListener('click', closeModal);
      m.querySelector('#admReset').addEventListener('click', function(e){
        e.preventDefault();
        if(confirm('이 기기에 저장된 관리자 설정(암호화된 토큰)을 지울까요?')){ clearBlob(); closeModal(); toast('관리자 설정을 지웠어요'); }
      });
      if(fromRemote){ var h = m.querySelector('.hint'); h.insertAdjacentHTML('afterbegin', '모든 기기 공용 관리자 설정을 찾았어요. 비밀번호만 입력하면 돼요.<br>'); }
    } else {
      var s = openModal('<h3>관리자 최초 설정 (이 기기에서 1번만)</h3>'
        + '<label>GitHub 토큰<input type="password" id="admTok" autocomplete="off" placeholder="github_pat_..."></label>'
        + '<label>새 관리자 비밀번호<input type="password" id="admPw1" autocomplete="new-password"></label>'
        + '<label>비밀번호 확인<input type="password" id="admPw2" autocomplete="new-password"></label>'
        + '<label class="chk"><input type="checkbox" id="admShareChk"> 모든 기기에서 비밀번호만으로 열기 (비밀번호 12자 이상 필요)</label>'
        + '<div class="err" id="admErr" style="display:none"></div>'
        + '<div class="btns"><button type="button" id="admCancel">취소</button><button type="button" class="pri" id="admOk">저장하고 열기</button></div>'
        + '<div class="hint"><b>토큰이 뭐예요?</b> GitHub가 "이 열쇠를 가진 사람은 이 사이트의 일정 파일을 고쳐도 된다"고 인정해 주는 긴 암호예요. 처음 한 번만 아래에서 만들어 붙여 넣어요.<br>'
        + '1) <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">여기를 눌러 토큰 만들기</a> (GitHub 로그인 필요)<br>'
        + '2) Token name: 아무 이름(예: pd-site) · Expiration: 1년 정도<br>'
        + '3) Repository access: <b>Only select repositories</b> → <b>pd-schedule</b> 선택<br>'
        + '4) Permissions → Repository permissions → <b>Contents</b>를 <b>Read and write</b>로<br>'
        + '5) 맨 아래 Generate token → 나온 <b>github_pat_...</b> 문자열을 복사해 위 칸에 붙여넣기<br>'
        + '토큰은 비밀번호로 암호화되어 <b>이 기기 브라우저에만</b> 저장돼요. 다른 기기(폰/PC)는 그 기기에서 한 번씩 더 설정해요.</div>');
      s.querySelector('#admCancel').addEventListener('click', closeModal);
      s.querySelector('#admOk').addEventListener('click', function(){
        var err = s.querySelector('#admErr'); err.style.display = 'none';
        var tok = s.querySelector('#admTok').value.trim(), p1 = s.querySelector('#admPw1').value, p2 = s.querySelector('#admPw2').value;
        var fail = function(t){ err.textContent = t; err.style.display = 'block'; };
        if(!tok) return fail('토큰을 입력해 주세요.');
        var share = s.querySelector('#admShareChk').checked;
        if(p1.length < (share ? 12 : 8)) return fail(share ? '모든 기기 공용으로 쓰려면 비밀번호를 12자 이상으로 해 주세요.' : '비밀번호는 8자 이상으로 해 주세요.');
        if(p1 !== p2) return fail('비밀번호 확인이 달라요.');
        S.token = tok;
        getIp().then(function(ip){ S.ip = ip; return gh(''); }).then(function(r){
          if(!r.ok) throw new Error('토큰으로 저장소에 접근할 수 없어요 ('+r.status+'). 토큰을 다시 확인해 주세요.');
          return r.json();
        }).then(function(repo){
          if(!repo.permissions || !repo.permissions.push) throw new Error('이 토큰에는 쓰기 권한(Contents: Read and write)이 없어요.');
          return encryptToken(tok, p1);
        }).then(function(b){
          if(!setBlob(b)) throw new Error('이 브라우저에 저장할 수 없어요 (사생활 보호 모드?).');
          if(!share) return null;
          return uploadShared(b);
        }).then(function(){
          enter(tok);
        }).catch(function(e){ S.token = null; fail(e.message || '설정에 실패했어요.'); });
      });
    }
  }

  function deviceTag(){
    var ua = navigator.userAgent || '';
    var mobile = /Mobile|Android|iPhone|iPad/.test(ua) ? '모바일' : 'PC';
    var os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '기기미상';
    var browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '브라우저미상';
    return mobile+'·'+os+'·'+browser;
  }
  function ipTag(){ return S.ip ? ' (IP '+S.ip+' · '+deviceTag()+')' : ' ('+deviceTag()+')'; }
  function uploadShared(blob){
    return gh('/contents/'+SHARED_PATH+'?ref='+GH.branch).then(function(r){ return r.ok ? r.json() : null; }).then(function(cur){
      return putFile(SHARED_PATH, JSON.stringify(blob)+'\n', cur ? cur.sha : null, 'admin: 모든 기기 공용 관리자 설정 올림'+ipTag());
    });
  }
  function removeShared(){
    return gh('/contents/'+SHARED_PATH+'?ref='+GH.branch).then(function(r){
      if(!r.ok) return null;
      return r.json().then(function(cur){
        return gh('/contents/'+SHARED_PATH, {method:'DELETE', body:JSON.stringify({message:'admin: 모든 기기 공용 관리자 설정 삭제'+ipTag(), sha:cur.sha, branch:GH.branch})});
      });
    });
  }
  function openShareModal(){
    var m = openModal('<h3>모든 기기에서 비밀번호만으로 열기</h3>'
      + '<div class="hint" style="margin-top:0">암호화된 토큰을 이 사이트 저장소에 올려서, 다른 기기에서도 <b>비밀번호만</b> 입력하면 편집할 수 있게 해요. 저장소는 공개라서 암호화된 값은 누구나 볼 수 있어요. <b>비밀번호가 쉬우면 위험하니 12자 이상의 긴 문장형 비밀번호</b>를 쓰세요.</div>'
      + '<label>공용 비밀번호 (12자 이상)<input type="password" id="shPw1" autocomplete="new-password"></label>'
      + '<label>비밀번호 확인<input type="password" id="shPw2" autocomplete="new-password"></label>'
      + '<div class="err" id="shErr" style="display:none"></div>'
      + '<div class="btns"><button type="button" id="shCancel">취소</button><button type="button" class="pri" id="shOk">올리기</button></div>');
    m.querySelector('#shCancel').addEventListener('click', closeModal);
    m.querySelector('#shOk').addEventListener('click', function(){
      var p1 = m.querySelector('#shPw1').value, p2 = m.querySelector('#shPw2').value, err = m.querySelector('#shErr');
      var fail = function(t){ err.textContent = t; err.style.display = 'block'; };
      if(p1.length < 12) return fail('12자 이상으로 해 주세요.');
      if(p1 !== p2) return fail('비밀번호 확인이 달라요.');
      encryptToken(S.token, p1).then(function(b){ setBlob(b); return uploadShared(b); }).then(function(){
        closeModal(); toast('올렸어요. 이제 다른 기기에서는 비밀번호만 입력하면 돼요. (1분쯤 뒤부터)'); refreshShareBtn();
      }).catch(function(e){ fail(e.message || '올리기에 실패했어요'); });
    });
  }
  function refreshShareBtn(){
    var b = document.getElementById('admShare'); if(!b) return;
    fetchRemoteBlob().then(function(rb){ b.setAttribute('data-shared', rb ? '1' : '0'); b.textContent = rb ? '공용 설정 끄기' : '모든 기기용으로 올리기'; });
  }

  function enter(tok){
    S.token = tok;
    openModal('<h3>일정 불러오는 중…</h3><div class="hint">GitHub에서 최신 일정을 직접 읽어 와요.</div>');
    Promise.resolve(opts.onEnter()).then(function(){
      S.on = true; S.dirty = {}; S.pending = [];
      document.body.classList.add('adm-on');
      opts.btn.textContent = '편집 중'; opts.btn.classList.add('on');
      closeModal(); buildBar(); opts.rerender();
      toast('편집 모드예요. [수정] [날짜 이동] [삭제] 버튼으로 고치고 아래 [저장]을 눌러요.');
    }).catch(function(e){ S.token = null; closeModal(); toast('불러오기에 실패했어요: '+(e.message||e)); });
  }

  function exit(force){
    if(!force && Object.keys(S.dirty).length && !confirm('저장하지 않은 변경이 있어요. 버리고 나갈까요?')) return;
    S.on = false; S.token = null; S.ip = null; S.dirty = {}; S.pending = [];
    document.body.classList.remove('adm-on');
    opts.btn.textContent = '관리자'; opts.btn.classList.remove('on');
    var bar = document.getElementById('admBar'); if(bar) bar.parentNode.removeChild(bar);
    if(opts.onExit) opts.onExit();
  }

  // ---------- 하단 바 ----------
  function buildBar(){
    var bar = document.getElementById('admBar');
    if(!bar){ bar = document.createElement('div'); bar.id = 'admBar'; bar.className = 'admbar'; document.body.appendChild(bar); }
    bar.innerHTML = '<span class="txt" id="admTxt"></span>'
      + '<button type="button" id="admShare">공용 설정</button>'
      + '<button type="button" id="admUndo">되돌리기</button>'
      + '<button type="button" class="pri" id="admSave">저장</button>'
      + '<button type="button" id="admOut">나가기</button>';
    bar.querySelector('#admSave').addEventListener('click', saveAll);
    bar.querySelector('#admUndo').addEventListener('click', function(){
      if(!S.pending.length) return;
      if(!confirm('저장하지 않은 변경을 모두 되돌릴까요?')) return;
      Promise.resolve(opts.onEnter()).then(function(){ S.dirty = {}; S.pending = []; opts.rerender(); updateBar(); toast('되돌렸어요'); });
    });
    bar.querySelector('#admOut').addEventListener('click', function(){ exit(false); });
    bar.querySelector('#admShare').addEventListener('click', function(){
      if(this.getAttribute('data-shared')==='1'){
        if(!confirm('공용 설정을 끌까요? 다른 기기에서는 토큰을 다시 입력해야 열 수 있어요.')) return;
        removeShared().then(function(){ toast('공용 설정을 껐어요'); refreshShareBtn(); }).catch(function(e){ toast(e.message||'실패했어요'); });
      } else openShareModal();
    });
    refreshShareBtn();
    updateBar();
  }
  function updateBar(){
    if(!S.on) return;
    var n = S.pending.length, t = document.getElementById('admTxt');
    if(t) t.textContent = n ? ('저장 안 된 변경 '+n+'건') : '편집 모드 · 변경 없음';
    var sv = document.getElementById('admSave'), un = document.getElementById('admUndo');
    if(sv) sv.disabled = !n; if(un) un.disabled = !n;
  }
  function log(text, pdIds){
    S.pending.push(text);
    (pdIds||[]).forEach(function(id){ S.dirty[id] = true; });
    updateBar();
  }

  // ---------- 저장 ----------
  function saveAll(){
    var ids = Object.keys(S.dirty);
    if(!ids.length && !S.pending.length) return;
    var sv = document.getElementById('admSave'); sv.disabled = true; sv.textContent = '저장 중…';
    var summary = S.pending.slice(0,3).join(', ')+(S.pending.length>3?' 외 '+(S.pending.length-3)+'건':'');
    var files = opts.getFiles();   // [{key, path, text, isNew}]
    var chain = Promise.resolve();
    files.forEach(function(f){
      if(!S.dirty[f.key]) return;
      chain = chain.then(function(){
        return putFile(f.path, f.text, f.isNew ? null : S.shas[f.key], 'admin: '+summary+' ['+f.key+']'+ipTag()).then(function(j){
          S.shas[f.key] = j.content.sha; delete S.dirty[f.key];
        });
      });
    });
    chain.then(function(){
      S.pending = []; sv.textContent = '저장'; updateBar();
      toast('저장했어요. 1분쯤 뒤 모든 사람 화면에 반영돼요.');
      if(opts.onSaved) opts.onSaved();
    }).catch(function(e){
      sv.textContent = '저장'; sv.disabled = false; updateBar(); toast(e.message || '저장에 실패했어요');
    });
  }

  // ---------- 공용 폼 ----------
  var CUSTOM_CAT = '__custom__';
  function catOptions(sel){
    var C = opts.cats || {};
    return '<option value="'+CUSTOM_CAT+'"'+(sel===CUSTOM_CAT?' selected':'')+' style="color:#ff7a1a;font-weight:bold;background:#2a1a10">✏️ 새 카테고리 직접 입력</option>'
      + '<option disabled>──────────</option>'
      + Object.keys(C).map(function(k){ return '<option value="'+k+'"'+(k===sel?' selected':'')+'>'+esc(C[k].label)+'</option>'; }).join('');
  }
  function catFieldHtml(idPrefix, sel){
    var C = opts.cats || {};
    var known = Object.keys(C).indexOf(sel) >= 0;
    var customVal = (sel && !known) ? sel : '';
    return '<label>분류<select id="'+idPrefix+'Cat">'+catOptions(known ? sel : CUSTOM_CAT)+'</select></label>'
      + '<label id="'+idPrefix+'CatCustomWrap" style="'+(known?'display:none':'')+'">새 카테고리 이름<input type="text" id="'+idPrefix+'CatCustom" value="'+esc(customVal)+'" placeholder="예: 유학반 설명회"></label>';
  }
  function wireCatToggle(m, idPrefix){
    var sel = m.querySelector('#'+idPrefix+'Cat'), wrap = m.querySelector('#'+idPrefix+'CatCustomWrap');
    sel.addEventListener('change', function(){ wrap.style.display = sel.value===CUSTOM_CAT ? '' : 'none'; });
  }
  function readCat(m, idPrefix){
    var sel = m.querySelector('#'+idPrefix+'Cat');
    if(sel.value===CUSTOM_CAT) return m.querySelector('#'+idPrefix+'CatCustom').value.trim();
    return sel.value;
  }
  var SCOPE_OPTS = [['','자동 (카테고리 기준)'], ['korea','한국'], ['japan','일본'], ['china','중국'], ['intl','한중일 동시(통역 필요)']];
  function scopeFieldHtml(idPrefix, sel){
    return '<label>국가<select id="'+idPrefix+'Scope">' + SCOPE_OPTS.map(function(o){
      return '<option value="'+o[0]+'"'+(o[0]===(sel||'')?' selected':'')+'>'+o[1]+'</option>';
    }).join('') + '</select></label>';
  }
  function openEdit(init, onOk){
    var m = openModal('<h3>일정 수정</h3>'
      + '<label>제목<input type="text" id="fTitle" value="'+esc(init.title)+'"></label>'
      + '<label>날짜<input type="date" id="fDate" value="'+init.date+'"></label>'
      + '<label>시간 (비우면 시간 없음)<input type="time" id="fTime" value="'+(init.time||'')+'"></label>'
      + catFieldHtml('f', init.category)
      + scopeFieldHtml('f', init.scope)
      + '<label class="chk"><input type="checkbox" id="fBlocks"'+(init.blocks?' checked':'')+'> 수업 있음 (해제하면 일정 아님·초록색)</label>'
      + (init.people ? peopleRows() : '')
      + '<div class="btns"><button type="button" id="fCancel">취소</button><button type="button" class="pri" id="fOk">적용</button></div>');
    wireCatToggle(m, 'f');
    if(init.people) wirePeople(m, init.checked);
    m.querySelector('#fCancel').addEventListener('click', closeModal);
    m.querySelector('#fOk').addEventListener('click', function(){
      var title = m.querySelector('#fTitle').value.trim(), date = m.querySelector('#fDate').value;
      var cat = readCat(m, 'f');
      if(!title || !date){ toast('제목과 날짜를 입력해 주세요'); return; }
      if(!cat){ toast('분류를 입력해 주세요'); return; }
      var who = collectWho(m);
      if(init.people && !who.length){ toast('강의자·검수자·통역자 중 1명 이상 체크해 주세요'); return; }
      closeModal();
      onOk({title:title, date:date, time:m.querySelector('#fTime').value || null, category:cat, scope:m.querySelector('#fScope').value || null, blocks:m.querySelector('#fBlocks').checked}, who);
    });
  }
  // 참여 PD 체크박스 목록: 강의자/검수자/통역자 역할마다 보여줄 사람과 순서가 따로예요.
  // 강의자: "~PD" 붙은 핵심/멘토 인원 → Gingerbread·Ben Samama·ATM·Sarah → Jordan Shaw·Charlotte Wilson·Lenno·영광의얼굴들·홍석찬 순.
  // 통역·검수 전담 인원은 강의자 목록에서 제외.
  var INSTRUCTOR_PINNED = ['michingamsung','heojunho','naseongjun','kimseonhwi','kimdohyeon','seosanghwan',
    'kimyoungbin','choihagyeom','kimyuchan','yasuda','heojin',
    'gingerbread','bensamama','atm','sarah',
    'jordanshow','charlottewilson','lenno','younggwang','hongseokchan'];
  var INSTRUCTOR_EXCLUDE = ['syunta','satsuki','honomi','ohani','moana','choiseongryung','sinpureunsol'];
  var REVIEWER_PDS = ['syunta','satsuki','honomi','ohani','moana','choiseongryung'];
  var INTERPRETER_PDS = ['sinpureunsol','heojunho','satsuki','syunta','honomi','ohani','moana','choiseongryung'];
  function byIds(all, ids){ return ids.map(function(id){ return all.filter(function(p){ return p.id===id; })[0]; }).filter(Boolean); }
  function instructorPds(){
    var all = opts.getPds().slice();
    var pinned = byIds(all, INSTRUCTOR_PINNED);
    var rest = all.filter(function(p){ return INSTRUCTOR_PINNED.indexOf(p.id)<0 && INSTRUCTOR_EXCLUDE.indexOf(p.id)<0; });
    return pinned.concat(rest);
  }
  function pdCheckGroup(role, label, pdList, allPds){
    var shownIds = pdList.map(function(p){ return p.id; });
    var addable = allPds.filter(function(p){ return shownIds.indexOf(p.id)<0; });
    return '<label>'+label+'</label><div class="pdcheck-group" id="pcg_'+role+'">' + pdList.map(function(p){
      return '<label class="chk"><input type="checkbox" data-pd="'+p.id+'" data-role="'+role+'"> '+esc(p.name)+'</label>';
    }).join('') + '</div>'
    + '<div class="pdadd-row"><select id="padd_'+role+'"><option value="">+ 목록에 없는 사람 추가…</option>'
      + addable.map(function(p){ return '<option value="'+p.id+'">'+esc(p.name)+'</option>'; }).join('')
      + '</select></div>';
  }
  function wirePdAdd(m, role, allPds){
    var sel = m.querySelector('#padd_'+role); if(!sel) return;
    sel.addEventListener('change', function(){
      var id = sel.value; if(!id) return;
      var p = allPds.filter(function(q){ return q.id===id; })[0]; if(!p) return;
      var lbl = document.createElement('label'); lbl.className = 'chk';
      lbl.innerHTML = '<input type="checkbox" data-pd="'+p.id+'" data-role="'+role+'" checked> '+esc(p.name);
      m.querySelector('#pcg_'+role).appendChild(lbl);
      sel.querySelector('option[value="'+id+'"]').remove();
      sel.value = '';
    });
  }
  function peopleRows(){
    var all = opts.getPds().slice();
    return '<div class="hint" style="margin-top:14px">역할별로 따로 체크해요 (같은 사람도 맞는 칸에서만). 체크한 사람 달력에 같이 들어가고, 체크를 풀면 그 사람 달력에서 빠져요. 통역자는 제목 뒤에 (통역), 검수자는 (검수)가 붙어요.</div>'
      + pdCheckGroup('main', '강의자 (강의·진행)', instructorPds(), all)
      + pdCheckGroup('rev', '검수자', byIds(all, REVIEWER_PDS), all)
      + pdCheckGroup('int', '통역자', byIds(all, INTERPRETER_PDS), all);
  }
  function wirePeople(m, checked){
    var all = opts.getPds().slice();
    ['main','rev','int'].forEach(function(r){ wirePdAdd(m, r, all); });
    (checked||[]).forEach(function(w){
      var cb = m.querySelector('input[data-pd="'+w.pd+'"][data-role="'+w.role+'"]');
      if(cb){ cb.checked = true; return; }
      var sel = m.querySelector('#padd_'+w.role);
      if(sel && sel.querySelector('option[value="'+w.pd+'"]')){ sel.value = w.pd; sel.dispatchEvent(new Event('change')); }
    });
  }
  function collectWho(m){
    return [].slice.call(m.querySelectorAll('input[type=checkbox][data-pd]')).filter(function(c){ return c.checked; }).map(function(c){ return {pd:c.getAttribute('data-pd'), role:c.getAttribute('data-role')}; });
  }
  // mode 'multi': 강의자/검수자/통역자 란을 따로 두고 체크 / mode 'single': 해당 PD 한 명
  function openAdd(init, onOk){
    var rows = '', all = opts.getPds().slice();
    if(init.mode==='multi'){
      rows = '<div class="hint" style="margin-top:14px">아래 세 칸은 역할별로 따로예요 — 같은 사람이라도 역할에 맞는 칸에서만 체크하세요 (최소 1명은 강의자에 체크). 목록에 없는 사람은 각 칸 아래 "+ 목록에 없는 사람 추가"로 PD 카드가 있는 아무나 담을 수 있어요.</div>'
        + pdCheckGroup('main', '강의자 (강의·진행)', instructorPds(), all)
        + pdCheckGroup('rev', '검수자', byIds(all, REVIEWER_PDS), all)
        + pdCheckGroup('int', '통역자', byIds(all, INTERPRETER_PDS), all);
    }
    var m = openModal('<h3>일정 추가</h3>'
      + '<label>제목<input type="text" id="aTitle" placeholder="예: AI 아티스트 9회차"></label>'
      + '<label>날짜<input type="date" id="aDate" value="'+(init.date||'')+'"></label>'
      + '<label>시간 (비우면 시간 없음)<input type="time" id="aTime" value="19:00"></label>'
      + catFieldHtml('a', init.category||'album')
      + scopeFieldHtml('a', init.scope)
      + '<label class="chk"><input type="checkbox" id="aBlocks" checked> 수업 있음</label>' + rows
      + '<div class="btns"><button type="button" id="aCancel">취소</button><button type="button" class="pri" id="aOk">추가</button></div>');
    wireCatToggle(m, 'a');
    if(init.mode==='multi'){ wirePeople(m, init.checked); }
    m.querySelector('#aCancel').addEventListener('click', closeModal);
    m.querySelector('#aOk').addEventListener('click', function(){
      var title = m.querySelector('#aTitle').value.trim(), d = m.querySelector('#aDate').value;
      var cat = readCat(m, 'a');
      var who = [].slice.call(m.querySelectorAll('input[type=checkbox][data-pd]')).filter(function(c){ return c.checked; }).map(function(c){ return {pd:c.getAttribute('data-pd'), role:c.getAttribute('data-role')}; });
      if(!title || !d){ toast('제목과 날짜를 입력해 주세요'); return; }
      if(!cat){ toast('분류를 입력해 주세요'); return; }
      if(init.mode==='multi' && !who.length){ toast('참여 PD를 1명 이상 골라 주세요'); return; }
      closeModal();
      onOk({title:title, date:d, time:m.querySelector('#aTime').value || null, category:cat, scope:m.querySelector('#aScope').value || null, blocks:m.querySelector('#aBlocks').checked}, who);
    });
  }

  function init(o){
    opts = o;
    // 같은 기기의 다른 탭에서 저장하면 이 탭도 바로 다시 불러와요 (편집 중이 아닐 때).
    window.addEventListener('storage', function(ev){
      if(ev.key && ev.key.indexOf(FRESH)===0 && ev.newValue && !S.on && opts.onExit) opts.onExit();
    });
    o.btn.addEventListener('click', function(){ if(S.on) exit(false); else showAuth(); });
    window.addEventListener('beforeunload', function(ev){
      if(S.on && S.pending.length){ ev.preventDefault(); ev.returnValue = ''; }
    });
  }

  return {init:init, state:S, esc:esc, toast:toast, openModal:openModal, closeModal:closeModal,
          openEdit:openEdit, openAdd:openAdd, log:log, updateBar:updateBar, loadPacks:loadPacks,
          fetchFile:fetchFile, putFile:putFile, serialize:serialize, isOn:function(){ return S.on; }};
})();

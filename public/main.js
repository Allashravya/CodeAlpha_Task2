const state = {
  token: null,
  username: null,
  socket: null,
  roomId: null,
  pcMap: new Map(), // peerId -> RTCPeerConnection
  dcMap: new Map(), // peerId -> RTCDataChannel
  stream: null,
  screenStream: null,
};

const el = (id)=>document.getElementById(id);
const log = (...a)=>console.log('[app]',...a);
const ALLOW_ORIGIN = location.origin; // server origin

// Auth
async function registerOrLogin(path){
  const username = el('username').value.trim();
  const password = el('password').value;
  if(!username || !password){ alert('enter username & password'); return; }
  const r = await fetch(`/api/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await r.json();
  if(!r.ok){ el('authStatus').textContent = data.error || 'failed'; return; }
  state.token = data.token; state.username = data.username;
  el('authStatus').textContent = `Logged in as ${state.username}`;
  el('btnJoin').disabled = false;
  el('btnSend').disabled = false;
  el('btnUpload').disabled = false;
  el('me').textContent = `token: ${state.token.slice(0,12)}...`;
}
el('btnRegister').onclick = ()=>registerOrLogin('register');
el('btnLogin').onclick = ()=>registerOrLogin('login');

// Room join & Socket.IO
async function joinRoom(){
  const roomId = el('roomId').value.trim() || 'default';
  state.roomId = roomId;
  state.socket = io('/rtc', { auth: { token: state.token } });
  wireSocket();
  state.socket.emit('joinRoom', { roomId });
  el('btnStart').disabled = false;
}
el('btnJoin').onclick = joinRoom;

function wireSocket(){
  const s = state.socket;
  s.on('connect', ()=>log('socket connected', s.id));
  s.on('peers', async (peers)=>{
    el('peerCount').textContent = peers.length;
    for(const id of peers) await connectToPeer(id, true);
  });
  s.on('peer-joined', async (id)=>{
    el('peerCount').textContent = Number(el('peerCount').textContent)+1;
    await connectToPeer(id, true);
  });
  s.on('peer-left', (id)=>{
    el('peerCount').textContent = Math.max(0, Number(el('peerCount').textContent)-1);
    removePeer(id);
  });
  s.on('offer', async ({ from, sdp })=>{
    await ensurePeer(from, false);
    await state.pcMap.get(from).setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await state.pcMap.get(from).createAnswer();
    await state.pcMap.get(from).setLocalDescription(answer);
    s.emit('answer', { target: from, sdp: state.pcMap.get(from).localDescription });
  });
  s.on('answer', async ({ from, sdp })=>{
    await state.pcMap.get(from).setRemoteDescription(new RTCSessionDescription(sdp));
  });
  s.on('ice-candidate', async ({ from, candidate })=>{
    try { await state.pcMap.get(from)?.addIceCandidate(candidate); } catch(e){ console.warn(e); }
  });
  s.on('draw', drawFromRemote);
  s.on('chat', addChat);
}

async function startCamera(){
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    state.stream = stream;
    el('localVideo').srcObject = stream;
    for(const pc of state.pcMap.values()){
      stream.getTracks().forEach(t => pc.addTrack(t, stream));
    }
    el('btnMic').disabled = false;
    el('btnCam').disabled = false;
    el('btnShare').disabled = false;
  } catch(e){
    alert('Could not start camera: ' + e.message);
  }
}
el('btnStart').onclick = startCamera;

function muteToggle(){
  const at = state.stream?.getAudioTracks?.()[0];
  if(at){ at.enabled = !at.enabled; el('btnMic').textContent = at.enabled ? 'Mute' : 'Unmute'; }
}
function camToggle(){
  const vt = state.stream?.getVideoTracks?.()[0];
  if(vt){ vt.enabled = !vt.enabled; el('btnCam').textContent = vt.enabled ? 'Hide Cam' : 'Show Cam'; }
}
el('btnMic').onclick = muteToggle;
el('btnCam').onclick = camToggle;

async function shareScreen(){
  try {
    state.screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const screenTrack = state.screenStream.getVideoTracks()[0];
    // Replace the video track in all senders
    for(const pc of state.pcMap.values()){
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if(sender) sender.replaceTrack(screenTrack);
    }
    screenTrack.onended = ()=>{
      // restore camera
      const camTrack = state.stream.getVideoTracks()[0];
      for(const pc of state.pcMap.values()){
        const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
        if(sender) sender.replaceTrack(camTrack);
      }
    };
  } catch(e){
    console.warn('screen share cancelled', e);
  }
}
el('btnShare').onclick = shareScreen;

// WebRTC helpers
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }];

async function ensurePeer(id, isInitiator){
  if(state.pcMap.has(id)) return state.pcMap.get(id);
  const pc = new RTCPeerConnection({ iceServers: STUN });
  state.pcMap.set(id, pc);

  // Attach local media
  if(state.stream){
    state.stream.getTracks().forEach(t => pc.addTrack(t, state.stream));
  }

  // Remote media elements
  pc.ontrack = (ev)=>{
    let video = document.getElementById('v_'+id);
    if(!video){
      video = document.createElement('video');
      video.id = 'v_'+id; video.autoplay = true; video.playsInline = true;
      document.getElementById('videos').appendChild(video);
    }
    video.srcObject = ev.streams[0];
  };

  // ICE
  pc.onicecandidate = (ev)=>{
    if(ev.candidate) state.socket.emit('ice-candidate', { target: id, candidate: ev.candidate });
  };

  // Data channel
  let dc;
  if(isInitiator){
    dc = pc.createDataChannel('chat');
    wireDC(id, dc);
  } else {
    pc.ondatachannel = (ev)=>wireDC(id, ev.channel);
  }

  return pc;
}

function wireDC(id, dc){
  state.dcMap.set(id, dc);
  dc.onopen = ()=>log('dc open', id);
  dc.onmessage = (e)=>addChat({ from: 'peer', msg: e.data, ts: Date.now() });
}

async function connectToPeer(id, isInitiator){
  const pc = await ensurePeer(id, isInitiator);
  if(isInitiator){
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    state.socket.emit('offer', { target: id, sdp: pc.localDescription });
  }
}

function removePeer(id){
  const pc = state.pcMap.get(id);
  if(pc){ pc.getSenders().forEach(s=>s.track && s.track.stop && s.track.stop()); pc.close(); }
  state.pcMap.delete(id);
  state.dcMap.delete(id);
  const video = document.getElementById('v_'+id);
  if(video) video.remove();
}

// Chat + file share
function addChat({ from, msg, ts }){
  const div = document.createElement('div');
  div.className = 'msg';
  const who = from === state.username ? 'me' : from;
  const time = new Date(ts).toLocaleTimeString();
  div.innerHTML = `<b>${who}</b> <small>${time}</small><br>${msg}`;
  el('chat').appendChild(div);
  el('chat').scrollTop = el('chat').scrollHeight;
}
el('btnSend').onclick = ()=>{
  const text = el('chatInput').value;
  if(!text) return;
  // send via data channel to all peers
  for(const dc of state.dcMap.values()){
    if(dc.readyState === 'open') dc.send(text);
  }
  // also via server to ensure delivery in demo
  state.socket.emit('chat', text);
  addChat({ from: state.username, msg: text, ts: Date.now() });
  el('chatInput').value='';
};

el('btnUpload').onclick = async ()=>{
  const f = el('fileInput').files[0];
  if(!f) return alert('choose a file');
  const fd = new FormData();
  fd.append('file', f);
  const r = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer '+state.token },
    body: fd
  });
  const data = await r.json();
  if(!r.ok) return alert(data.error || 'upload failed');
  const link = location.origin + data.url;
  const text = `Shared file: <a href="${link}" target="_blank">${f.name}</a>`;
  // announce in chat
  state.socket.emit('chat', text);
  addChat({ from: state.username, msg: text, ts: Date.now() });
};

// Whiteboard
const canvas = el('whiteboard');
const ctx = canvas.getContext('2d');
let drawing = false, last = null;

canvas.addEventListener('mousedown', (e)=>{ drawing=true; last=point(e); });
canvas.addEventListener('mouseup', ()=>drawing=false);
canvas.addEventListener('mouseleave', ()=>drawing=false);
canvas.addEventListener('mousemove', (e)=>{
  if(!drawing) return;
  const p = point(e);
  const payload = { from:last, to:p, color: el('color').value, size: parseInt(el('size').value,10) };
  draw(payload);
  state.socket.emit('draw', payload);
  last = p;
});
el('btnClear').onclick = ()=>{ ctx.clearRect(0,0,canvas.width,canvas.height); };

function point(e){
  const r = canvas.getBoundingClientRect();
  return { x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) };
}
function draw(d){
  ctx.strokeStyle = d.color;
  ctx.lineWidth = d.size;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(d.from.x, d.from.y);
  ctx.lineTo(d.to.x, d.to.y);
  ctx.stroke();
}
function drawFromRemote(d){ draw(d); }

// Enable HTTPS warnings note (demo uses http)
window.addEventListener('load', ()=>{
  el('authStatus').textContent = 'Register or login to begin';
});

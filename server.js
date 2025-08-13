require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || `http://localhost:${PORT}`;
const JWT_SECRET = process.env.JWT_SECRET || 'changeme_super_secret';

app.use(cors({ origin: ALLOW_ORIGIN, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// In-memory "database" for demo purposes only
const users = new Map(); // username -> { username, passhash }
const rooms = new Map(); // roomId -> Set(socketId)

// Auth helpers
function signToken(username){
  return jwt.sign({ sub: username }, JWT_SECRET, { expiresIn: '12h' });
}
function authMiddleware(req, res, next){
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if(!token) return res.status(401).json({ error: 'No token' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload.sub;
    next();
  } catch(e){
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// Auth routes
app.post('/api/register', async (req, res) => {
  const { username, password } = req.body;
  if(!username || !password) return res.status(400).json({ error: 'username & password required' });
  if(users.has(username)) return res.status(409).json({ error: 'User exists' });
  const passhash = await bcrypt.hash(password, 10);
  users.set(username, { username, passhash });
  const token = signToken(username);
  return res.json({ token, username });
});

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  const user = users.get(username);
  if(!user) return res.status(401).json({ error: 'Invalid credentials' });
  const ok = await bcrypt.compare(password, user.passhash);
  if(!ok) return res.status(401).json({ error: 'Invalid credentials' });
  const token = signToken(username);
  return res.json({ token, username });
});

app.get('/api/verify', authMiddleware, (req, res) => {
  res.json({ ok: true, username: req.user });
});

// File upload (simple demo, stores to disk)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, 'uploads');
    if(!fs.existsSync(dir)) fs.mkdirSync(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const safe = Date.now() + '_' + file.originalname.replace(/[^a-zA-Z0-9_.-]/g, '_');
    cb(null, safe);
  }
});
const upload = multer({ storage });

app.post('/api/upload', authMiddleware, upload.single('file'), (req, res) => {
  const url = `/uploads/${req.file.filename}`;
  res.json({ url });
});

// Serve static
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use('/', express.static(path.join(__dirname, 'public')));

// Socket.IO for signaling + collab
const io = new Server(server, {
  cors: { origin: ALLOW_ORIGIN, methods: ['GET','POST'] }
});

const rtc = io.of('/rtc');

// Socket auth using token in handshake query
rtc.use((socket, next) => {
  const { token } = socket.handshake.auth || socket.handshake.query || {};
  if(!token) return next(new Error('no token'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    socket.username = payload.sub;
    next();
  } catch(e){
    next(new Error('invalid token'));
  }
});

rtc.on('connection', (socket) => {
  let currentRoom = null;

  socket.on('joinRoom', ({ roomId }) => {
    if(currentRoom) socket.leave(currentRoom);
    currentRoom = roomId;
    socket.join(roomId);
    if(!rooms.has(roomId)) rooms.set(roomId, new Set());
    rooms.get(roomId).add(socket.id);

    // send existing peers to new one
    const peers = Array.from(rooms.get(roomId)).filter(id => id !== socket.id);
    socket.emit('peers', peers);

    // notify others
    socket.to(roomId).emit('peer-joined', socket.id);
  });

  // WebRTC signaling relays
  socket.on('offer', ({ target, sdp }) => {
    rtc.to(target).emit('offer', { from: socket.id, sdp });
  });
  socket.on('answer', ({ target, sdp }) => {
    rtc.to(target).emit('answer', { from: socket.id, sdp });
  });
  socket.on('ice-candidate', ({ target, candidate }) => {
    rtc.to(target).emit('ice-candidate', { from: socket.id, candidate });
  });

  // Whiteboard + chat broadcast within room
  socket.on('draw', (data) => {
    if(currentRoom) socket.to(currentRoom).emit('draw', data);
  });
  socket.on('chat', (msg) => {
    if(currentRoom) socket.to(currentRoom).emit('chat', { from: socket.username, msg, ts: Date.now() });
  });

  socket.on('disconnect', () => {
    if(currentRoom && rooms.has(currentRoom)){
      rooms.get(currentRoom).delete(socket.id);
      if(rooms.get(currentRoom).size === 0) rooms.delete(currentRoom);
      socket.to(currentRoom).emit('peer-left', socket.id);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Open http://localhost:${PORT} in your browser`);
});

# RTC Collab Starter

A minimal video conferencing + collaboration starter using:
- **WebRTC** for media & data channels (mesh, suitable for small rooms)
- **Socket.IO** for signaling + whiteboard + fallback chat
- **Express** for static hosting, JWT auth, and simple file upload
- **Canvas** whiteboard synced via Socket.IO
- **Screen sharing** via `getDisplayMedia`

> Demo-only security: JWT + in-memory users. In production, add HTTPS, database, and a TURN server.

## Quick Start

```bash
# 1) Extract and install
npm install

# 2) Run
npm start
# Open http://localhost:3000
```

## Features implemented
- Register/Login, JWT stored in memory (not persisted)
- Join a room (type an id), auto-connect to new peers (mesh)
- Start camera/mic, mute/hide, screen share
- Text chat (data channel) and server-broadcast
- Whiteboard draw sync
- File upload to `/uploads` and link shared in chat

## Notes
- WebRTC already encrypts media (SRTP) and data channels (DTLS-SRTP). Use **HTTPS/TLS** in production to protect signaling and tokens.
- Add a **TURN** server for NAT traversal reliability (e.g., coturn). Replace `iceServers` with your STUN+TURN config.
- For >4–6 participants, consider an **SFU** (e.g., mediasoup, LiveKit, Jitsi) instead of mesh.

## Environment
Create `.env` (already included):
```
PORT=3000
JWT_SECRET=changeme_super_secret
ALLOW_ORIGIN=http://localhost:3000
```

## File Upload
Uploads are stored in `/uploads` and served statically at `/uploads/*`. This is for demo only.

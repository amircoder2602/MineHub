MineHub Pro 2.1 - PostgreSQL edition

Deployment overview:
1. Create a free PostgreSQL project at Neon.
2. Copy its connection string (keep it private).
3. In Render, set DATABASE_URL to that connection string.
4. Set ADMIN_PASSWORD to a unique password of at least 12 characters.
5. Set SESSION_SECRET to a random secret of at least 32 characters.
6. Set NODE_ENV=production. Do not set PORT; Render provides it.
7. Build command: npm install
8. Start command: npm start

The app stores servers, votes, and admin sessions in PostgreSQL.
Never commit a real .env file or publish DATABASE_URL, ADMIN_PASSWORD, or SESSION_SECRET.
Neon's free plan has usage limits; monitor the current plan limits and keep a separate backup of important data.

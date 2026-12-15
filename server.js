require("dotenv").config();
const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
if (!ADMIN_PASSWORD || !SESSION_SECRET || !DATABASE_URL) {
  throw new Error("Set DATABASE_URL, ADMIN_PASSWORD, and SESSION_SECRET environment variables.");
}
if (process.env.NODE_ENV === "production" && ADMIN_PASSWORD.length < 12) {
  throw new Error("ADMIN_PASSWORD must be at least 12 characters in production.");
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "150kb" }));
app.set("trust proxy", 1);
app.use(session({
  store: new PgSession({ pool, tableName: "user_sessions", createTableIfMissing: true }),
  name: "minehub.sid", secret: SESSION_SECRET, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 8 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, "public")));

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS servers (
      id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '', version TEXT DEFAULT 'نامشخص', icon_url TEXT DEFAULT '',
      banner_url TEXT DEFAULT '', status_mode TEXT NOT NULL DEFAULT 'auto',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS votes (
      id BIGSERIAL PRIMARY KEY, server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      voter_hash TEXT NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(server_id,voter_hash)
    );
  `);
}

const cache = new Map();
const clean = (v, n=180) => String(v ?? "").trim().slice(0,n);
const safeUrl = v => { try { const u=new URL(v); return ["http:","https:"].includes(u.protocol)?u.toString():""; } catch { return ""; } };
const adminOnly = (req,res,next) => req.session.isAdmin ? next() : res.status(401).json({error:"ابتدا وارد پنل مدیریت شوید."});
async function voteStats(id) {
  const r = await pool.query("SELECT COUNT(*)::int AS votes, ROUND(AVG(rating),1) AS rating FROM votes WHERE server_id=$1",[id]);
  return r.rows[0];
}
async function live(server) {
  if (server.status_mode === "building") return {status:"building",online:false,playersOnline:0,playersMax:0,players:[],liveVersion:server.version};
  if (server.status_mode === "ready") return {status:"ready",online:false,playersOnline:0,playersMax:0,players:[],liveVersion:server.version};
  const old=cache.get(String(server.id));
  if (old && Date.now()-old.at<30000) return old.value;
  let value;
  try {
    const r=await fetch("https://api.mcsrvstat.us/3/"+encodeURIComponent(server.address),{signal:AbortSignal.timeout(7000)});
    if(!r.ok) throw new Error("status unavailable");
    const d=await r.json();
    value={status:d.online?"online":"offline",online:!!d.online,playersOnline:d.players?.online||0,playersMax:d.players?.max||0,
      players:Array.isArray(d.players?.list)?d.players.list.slice(0,30).map(p=>typeof p==="string"?p:p.name).filter(Boolean):[],
      liveVersion:d.version||server.version};
  } catch { value={status:"unknown",online:false,playersOnline:0,playersMax:0,players:[],liveVersion:server.version}; }
  cache.set(String(server.id),{at:Date.now(),value}); return value;
}
async function decorate(row) { return {...row,...await live(row),...await voteStats(row.id)}; }
function parseServer(b) {
  const name=clean(b.name,50), address=clean(b.address,150);
  if(!name||!address||/[<>\\s]/.test(address)) return {error:"نام و آدرس معتبر سرور الزامی است."};
  return {value:{name,address,description:clean(b.description,240),version:clean(b.version,40)||"نامشخص",
    icon_url:safeUrl(b.iconUrl),banner_url:safeUrl(b.bannerUrl),
    status_mode:["auto","ready","building"].includes(b.statusMode)?b.statusMode:"auto"}};
}

app.get("/api/servers",async(req,res)=>{
  try { const r=await pool.query("SELECT * FROM servers ORDER BY id DESC"); res.json(await Promise.all(r.rows.map(decorate))); }
  catch(e) { console.error(e); res.status(500).json({error:"خطا در دریافت فهرست سرورها."}); }
});
app.get("/api/servers/:id",async(req,res)=>{
  try { const r=await pool.query("SELECT * FROM servers WHERE id=$1",[req.params.id]);
    if(!r.rowCount)return res.status(404).json({error:"سرور پیدا نشد."}); res.json(await decorate(r.rows[0]));
  } catch(e) { console.error(e); res.status(500).json({error:"خطا در دریافت سرور."}); }
});
app.post("/api/servers/:id/vote",rateLimit({windowMs:3600000,limit:10}),async(req,res)=>{
  const id=req.params.id, rating=Number(req.body.rating);
  if(!Number.isInteger(rating)||rating<1||rating>5)return res.status(400).json({error:"امتیاز باید بین ۱ تا ۵ باشد."});
  try {
    if(!(await pool.query("SELECT id FROM servers WHERE id=$1",[id])).rowCount)return res.status(404).json({error:"سرور پیدا نشد."});
    const ip=req.ip||req.socket.remoteAddress||"unknown";
    const hash=crypto.createHash("sha256").update(ip+SESSION_SECRET).digest("hex");
    await pool.query("INSERT INTO votes(server_id,voter_hash,rating) VALUES($1,$2,$3)",[id,hash,rating]);
    res.json({success:true,...await voteStats(id)});
  } catch(e) { if(e.code==="23505")return res.status(409).json({error:"از این شبکه قبلاً برای این سرور رأی ثبت شده است."});
    console.error(e); res.status(500).json({error:"ثبت رأی انجام نشد."}); }
});
app.post("/api/admin/login",rateLimit({windowMs:900000,limit:8}), (req,res)=>{
  if(String(req.body.password||"")!==ADMIN_PASSWORD)return res.status(401).json({error:"رمز عبور اشتباه است."});
  req.session.isAdmin=true; res.json({success:true});
});
app.post("/api/admin/logout",(req,res)=>req.session.destroy(()=>res.json({success:true})));
app.get("/api/admin/me",(req,res)=>res.json({authenticated:!!req.session.isAdmin}));
app.post("/api/admin/servers",adminOnly,async(req,res)=>{
  const p=parseServer(req.body); if(p.error)return res.status(400).json({error:p.error});
  try { const v=p.value; const x=await pool.query(`INSERT INTO servers(name,address,description,version,icon_url,banner_url,status_mode)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[v.name,v.address,v.description,v.version,v.icon_url,v.banner_url,v.status_mode]);
    res.status(201).json({success:true,id:x.rows[0].id});
  } catch(e) { if(e.code==="23505")return res.status(409).json({error:"این آدرس قبلاً ثبت شده است."}); console.error(e); res.status(500).json({error:"ثبت سرور انجام نشد."}); }
});
app.put("/api/admin/servers/:id",adminOnly,async(req,res)=>{
  const p=parseServer(req.body); if(p.error)return res.status(400).json({error:p.error});
  try { const v=p.value; const x=await pool.query(`UPDATE servers SET name=$1,address=$2,description=$3,version=$4,icon_url=$5,banner_url=$6,status_mode=$7 WHERE id=$8`,
    [v.name,v.address,v.description,v.version,v.icon_url,v.banner_url,v.status_mode,req.params.id]);
    if(!x.rowCount)return res.status(404).json({error:"سرور پیدا نشد."}); cache.delete(String(req.params.id)); res.json({success:true});
  } catch(e) { if(e.code==="23505")return res.status(409).json({error:"این آدرس قبلاً ثبت شده است."}); console.error(e); res.status(500).json({error:"ویرایش سرور انجام نشد."}); }
});
app.delete("/api/admin/servers/:id",adminOnly,async(req,res)=>{
  try { const x=await pool.query("DELETE FROM servers WHERE id=$1",[req.params.id]);
    if(!x.rowCount)return res.status(404).json({error:"سرور پیدا نشد."}); cache.delete(String(req.params.id)); res.json({success:true});
  } catch(e) { console.error(e); res.status(500).json({error:"حذف سرور انجام نشد."}); }
});
app.get("/admin",(req,res)=>res.sendFile(path.join(__dirname,"public","admin.html")));
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));

initDb().then(()=>app.listen(PORT,()=>console.log(`MineHub Pro listening on ${PORT}`)))
  .catch(e=>{ console.error("Database initialization failed:",e); process.exit(1); });

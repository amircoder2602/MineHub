require("dotenv").config();
const express = require("express");
const session = require("express-session");
const Database = require("better-sqlite3");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "change-me-now";
const SESSION_SECRET = process.env.SESSION_SECRET || "development-secret-change-this";
if (process.env.NODE_ENV === "production" && ADMIN_PASSWORD === "change-me-now") {
  throw new Error("Set ADMIN_PASSWORD before production deployment.");
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "150kb" }));
app.use(session({
  name: "minehub.sid", secret: SESSION_SECRET, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 8 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, "public")));

const db = new Database(path.join(__dirname, "minehub.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS servers (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, address TEXT NOT NULL UNIQUE,
 description TEXT DEFAULT '', version TEXT DEFAULT 'نامشخص', icon_url TEXT DEFAULT '',
 banner_url TEXT DEFAULT '', status_mode TEXT NOT NULL DEFAULT 'auto',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS votes (
 id INTEGER PRIMARY KEY AUTOINCREMENT, server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
 voter_hash TEXT NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(server_id,voter_hash)
);`);

const cache = new Map();
const clean = (v, n=180) => String(v ?? "").trim().slice(0,n);
const safeUrl = v => { try { const u=new URL(v); return ["http:","https:"].includes(u.protocol)?u.toString():""; } catch { return ""; } };
const adminOnly = (req,res,next) => req.session.isAdmin ? next() : res.status(401).json({error:"ابتدا وارد پنل مدیریت شوید."});
const voteStats = id => db.prepare("SELECT COUNT(*) AS votes, ROUND(AVG(rating),1) AS rating FROM votes WHERE server_id=?").get(id);

async function live(server) {
  if (server.status_mode === "building") return {status:"building",online:false,playersOnline:0,playersMax:0,players:[],liveVersion:server.version};
  if (server.status_mode === "ready") return {status:"ready",online:false,playersOnline:0,playersMax:0,players:[],liveVersion:server.version};
  const old=cache.get(server.id);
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
  cache.set(server.id,{at:Date.now(),value}); return value;
}
async function decorate(row) { return {...row,...await live(row),...voteStats(row.id)}; }
function parseServer(b) {
  const name=clean(b.name,50), address=clean(b.address,150);
  if(!name||!address||/[<>\\s]/.test(address)) return {error:"نام و آدرس معتبر سرور الزامی است."};
  return {value:{name,address,description:clean(b.description,240),version:clean(b.version,40)||"نامشخص",
    icon_url:safeUrl(b.iconUrl),banner_url:safeUrl(b.bannerUrl),
    status_mode:["auto","ready","building"].includes(b.statusMode)?b.statusMode:"auto"}};
}

app.get("/api/servers",async(req,res)=>{
  const rows=db.prepare("SELECT * FROM servers ORDER BY id DESC").all();
  res.json(await Promise.all(rows.map(decorate)));
});
app.get("/api/servers/:id",async(req,res)=>{
  const row=db.prepare("SELECT * FROM servers WHERE id=?").get(Number(req.params.id));
  if(!row)return res.status(404).json({error:"سرور پیدا نشد."});
  res.json(await decorate(row));
});
app.post("/api/servers/:id/vote",rateLimit({windowMs:3600000,limit:10}), (req,res)=>{
  const id=Number(req.params.id), rating=Number(req.body.rating);
  if(!Number.isInteger(rating)||rating<1||rating>5)return res.status(400).json({error:"امتیاز باید بین ۱ تا ۵ باشد."});
  if(!db.prepare("SELECT id FROM servers WHERE id=?").get(id))return res.status(404).json({error:"سرور پیدا نشد."});
  const ip=req.ip||req.socket.remoteAddress||"unknown";
  const hash=crypto.createHash("sha256").update(ip+SESSION_SECRET).digest("hex");
  try { db.prepare("INSERT INTO votes(server_id,voter_hash,rating) VALUES(?,?,?)").run(id,hash,rating); }
  catch { return res.status(409).json({error:"از این شبکه قبلاً برای این سرور رأی ثبت شده است."}); }
  res.json({success:true,...voteStats(id)});
});
app.post("/api/admin/login",rateLimit({windowMs:900000,limit:8}), (req,res)=>{
  if(String(req.body.password||"")!==ADMIN_PASSWORD)return res.status(401).json({error:"رمز عبور اشتباه است."});
  req.session.isAdmin=true; res.json({success:true});
});
app.post("/api/admin/logout",(req,res)=>req.session.destroy(()=>res.json({success:true})));
app.get("/api/admin/me",(req,res)=>res.json({authenticated:!!req.session.isAdmin}));
app.post("/api/admin/servers",adminOnly,(req,res)=>{
  const p=parseServer(req.body); if(p.error)return res.status(400).json({error:p.error});
  try { const x=db.prepare("INSERT INTO servers(name,address,description,version,icon_url,banner_url,status_mode) VALUES(@name,@address,@description,@version,@icon_url,@banner_url,@status_mode)").run(p.value);
    res.status(201).json({success:true,id:x.lastInsertRowid});
  } catch { res.status(409).json({error:"این آدرس قبلاً ثبت شده است."}); }
});
app.put("/api/admin/servers/:id",adminOnly,(req,res)=>{
  const p=parseServer(req.body); if(p.error)return res.status(400).json({error:p.error});
  const x=db.prepare("UPDATE servers SET name=@name,address=@address,description=@description,version=@version,icon_url=@icon_url,banner_url=@banner_url,status_mode=@status_mode WHERE id=@id").run({...p.value,id:Number(req.params.id)});
  if(!x.changes)return res.status(404).json({error:"سرور پیدا نشد."});
  cache.delete(Number(req.params.id)); res.json({success:true});
});
app.delete("/api/admin/servers/:id",adminOnly,(req,res)=>{
  const id=Number(req.params.id), x=db.prepare("DELETE FROM servers WHERE id=?").run(id);
  if(!x.changes)return res.status(404).json({error:"سرور پیدا نشد."});
  cache.delete(id); res.json({success:true});
});
app.get("/admin",(req,res)=>res.sendFile(path.join(__dirname,"public","admin.html")));
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,()=>console.log(`MineHub Pro: http://localhost:${PORT}`));

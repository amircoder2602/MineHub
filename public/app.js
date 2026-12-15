let servers=[], mode="all";
const $=s=>document.querySelector(s), fa=n=>Number(n||0).toLocaleString("fa-IR");
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const labels={online:"آنلاین",offline:"آفلاین",ready:"موجود / آماده",building:"در حال ساخت",unknown:"نامشخص"};
async function load(){
 $("#grid").innerHTML="<p>در حال دریافت اطلاعات...</p>";
 try{const r=await fetch("/api/servers");if(!r.ok)throw Error("دریافت اطلاعات ناموفق بود");servers=await r.json();render();}
 catch(e){$("#grid").innerHTML=`<p>${esc(e.message)}؛ سرور برنامه را اجرا کن.</p>`;}
}
function render(){
 const q=$("#search").value.toLowerCase().trim();
 const list=servers.filter(s=>(mode==="all"||s.status===mode)&&`${s.name} ${s.address} ${s.description}`.toLowerCase().includes(q));
 $("#grid").innerHTML=list.length?list.map(s=>`<article class="card" data-id="${s.id}" tabindex="0">
 <div class="banner" style="${s.banner_url?`background-image:url('${esc(s.banner_url)}')`:""}"></div><div class="body">
 <div class="line">${s.icon_url?`<img class="icon" src="${esc(s.icon_url)}" alt="">`:'<div class="icon icon-fallback">⛏</div>'}<span class="status ${s.status}">${labels[s.status]||"نامشخص"}</span></div>
 <h3>${esc(s.name)}</h3><p class="desc">${esc(s.description||"سرور ماینکرفت")}</p>
 <div class="meta"><span>بازیکنان آنلاین</span><b>${s.status==="online"?`${fa(s.playersOnline)} / ${fa(s.playersMax)}`:"—"}</b></div>
 <div class="players"><strong>بازیکنان حاضر</strong><div class="tags">${s.players?.length?s.players.slice(0,8).map(p=>`<span class="tag">${esc(p)}</span>`).join(""):'<small class="desc">نام بازیکنان در دسترس نیست</small>'}</div></div>
 <div class="meta"><span>نسخه: ${esc(s.liveVersion||s.version)}</span><b class="rating">★ ${s.rating||"—"} (${fa(s.votes)} رأی)</b></div></div></article>`).join(""):'<p class="empty">سروری پیدا نشد.</p>';
 $("#total").textContent=fa(servers.length);$("#players").textContent=fa(servers.reduce((n,s)=>n+(s.status==="online"?s.playersOnline:0),0));$("#live").textContent=fa(servers.filter(s=>s.status==="online").length);
}
$("#search").addEventListener("input",render);$("#refresh").addEventListener("click",load);
document.querySelectorAll("[data-filter]").forEach(b=>b.addEventListener("click",()=>{document.querySelectorAll("[data-filter]").forEach(x=>x.classList.remove("active"));b.classList.add("active");mode=b.dataset.filter;render();}));
async function details(id){
 const s=servers.find(x=>x.id===Number(id));if(!s)return;
 $("#details").innerHTML=`<div class="detail-banner" style="${s.banner_url?`background-image:url('${esc(s.banner_url)}')`:""}"></div>
 <div class="detail-head">${s.icon_url?`<img src="${esc(s.icon_url)}" alt="">`:"<b>⛏</b>"}<h2>${esc(s.name)}</h2></div>
 <p class="detail-info">${esc(s.description)}<br>آدرس: <b dir="ltr">${esc(s.address)}</b><br>وضعیت: ${labels[s.status]}<br>نسخه: ${esc(s.liveVersion||s.version)}</p>
 <p>بازیکنان آنلاین: <b>${s.status==="online"?`${fa(s.playersOnline)} / ${fa(s.playersMax)}`:"—"}</b></p><h4>بازیکنان حاضر</h4><div class="tags">${s.players?.length?s.players.map(p=>`<span class="tag">${esc(p)}</span>`).join(""):"<small>فهرست بازیکنان توسط سرور منتشر نشده است.</small>"}</div>
 <h4>به سرور امتیاز بده</h4><div class="stars">${[1,2,3,4,5].map(n=>`<button data-vote="${n}">★ ${n}</button>`).join("")}</div>
 <p class="detail-info">امتیاز: ★ ${s.rating||"بدون رأی"} · ${fa(s.votes)} رأی</p><button class="copy" id="copy">کپی IP سرور</button>`;
 $("#shade").hidden=false;
 $("#copy").onclick=async()=>{try{await navigator.clipboard.writeText(s.address);$("#copy").textContent="کپی شد ✓";}catch{$("#copy").textContent=s.address;}};
 document.querySelectorAll("[data-vote]").forEach(b=>b.onclick=async()=>{try{const r=await fetch(`/api/servers/${s.id}/vote`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({rating:Number(b.dataset.vote)})});const d=await r.json();if(!r.ok)throw Error(d.error);alert("رأی ثبت شد؛ ممنون!");$("#shade").hidden=true;load();}catch(e){alert(e.message);}});
}
$("#grid").addEventListener("click",e=>{const c=e.target.closest("[data-id]");if(c)details(c.dataset.id);});
$("#grid").addEventListener("keydown",e=>{if(e.key==="Enter"){const c=e.target.closest("[data-id]");if(c)details(c.dataset.id);}});
$("#close").onclick=()=>$("#shade").hidden=true;$("#shade").onclick=e=>{if(e.target===$("#shade"))$("#shade").hidden=true;};document.addEventListener("keydown",e=>{if(e.key==="Escape")$("#shade").hidden=true;});
load();

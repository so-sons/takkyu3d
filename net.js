/* 公開ページ用の対戦通信。2台のスマホを WebRTC（PeerJS）で直接つなぐ。
   観戦する人は部屋を作った人につなぎ、その人が2人分の状態を中継する。
   ゲーム本体が使う形（部屋に入る・自分の状態を知らせる・相手の状態を読む）だけを用意する。 */
(function(){
  if(!window.Peer) return;
  const PREFIX='takkyu3d-v1-';                 // 公開の接続サーバーで他と混ざらないための名前
  const OPTS=window.__peerOpts;                // テスト用の差し替え
  const STALE=6000;                            // これだけ音沙汰がなければ相手はいないとみなす
  const MAX_WATCH=8;                           // 観戦できる人数（部屋を作った人のスマホが全員に送るため）
  const fail=msg=>{ const e=new Error(msg); e.ttMessage=msg; return e; };
  const explain=e=>fail(
    e&&e.type==='peer-unavailable'?'その部屋が見つかりません。番号を確かめてください。':
    e&&e.type==='unavailable-id'?'番号が重なりました。もう一度「部屋を作る」を押してください。':
    '通信サーバーにつながりません。電波の良い所で、もう一度試してください。');

  function openPeer(id){
    return new Promise((resolve,reject)=>{
      const peer=id?new Peer(id,OPTS):new Peer(OPTS);
      const timer=setTimeout(()=>{ peer.destroy(); reject(explain()); },12000);
      let opened=false;
      peer.on('error',e=>{ if(!opened){ clearTimeout(timer); peer.destroy(); reject(explain(e)); } });
      peer.once('open',()=>{ opened=true; clearTimeout(timer); resolve(peer); });
    });
  }

  async function join(name,role){
    const hostId=PREFIX+String(name).replace(/\D/g,'');
    const peer=await openPeer(role==='host'?hostId:null);
    const mine={};
    let conn=null, other=null, left=false, redial=null;
    let game=null;                                // 観戦側：中継された2人分の状態
    const watchers=new Map();                     // ホスト側：観戦者の接続
    const live=o=>!!o&&Date.now()-o.t<STALE;
    const fresh=()=>live(other);
    const send=()=>{
      if(conn&&conn.open) conn.send({t:'p',pres:mine});
      if(!watchers.size) return;
      const m={t:'w',host:{id:hostId,pres:mine},guest:fresh()?{id:other.id,pres:other.presence}:null};
      watchers.forEach((w,c)=>{
        if(Date.now()-w.t>STALE*2){ watchers.delete(c); c.close(); return; }
        // 回線が詰まっている人には送りためない（次の1回で最新が届く）
        if(c.open&&!(c.dataChannel&&c.dataChannel.bufferedAmount>60000)) c.send(m);
      });
    };
    let ticks=0;
    const beat=setInterval(()=>{
      send(); ticks++;
      if(ticks%3===0) revive();                     // 接続サーバーから外れていたら戻る
      if(redial&&ticks%5===0&&!(role==='watch'?live(game):fresh())) redial();   // 参加・観戦側：相手の声が無ければ、つなぎ直し続ける
    },1000);
    // 別のアプリに切り替えると接続サーバーから外れることがあるので、戻ったらつなぎ直す
    const revive=()=>{ if(!left&&!peer.destroyed&&peer.disconnected) peer.reconnect(); };
    peer.on('disconnected',()=>setTimeout(revive,1000));
    document.addEventListener('visibilitychange',revive);

    function close(){
      if(left) return; left=true;
      clearInterval(beat); document.removeEventListener('visibilitychange',revive);
      peer.destroy();
    }
    function wire(c,onFirst,onFull){
      c.on('data',m=>{
        if(!m||typeof m!=='object'||c!==conn) return;
        if(m.t==='full'){ if(onFull) onFull(); return; }
        if(role==='watch'){
          if(m.t!=='w'||!m.host||!m.host.pres) return;
          game={host:m.host,guest:m.guest&&m.guest.pres?m.guest:null,t:Date.now()};
          if(onFirst){ onFirst(); onFirst=null; }
          return;
        }
        if(m.t!=='p'||!m.pres||typeof m.pres!=='object') return;
        other={id:c.peer,presence:m.pres,t:Date.now()};
        if(onFirst){ onFirst(); onFirst=null; }
      });
      c.on('open',send);
      c.on('error',()=>{});
    }

    if(role==='host'){
      peer.on('connection',c=>{
        if(c.metadata&&c.metadata.role==='watch'){
          if(watchers.size>=MAX_WATCH){ c.on('open',()=>{ c.send({t:'full'}); setTimeout(()=>c.close(),800); }); return; }
          const w={t:Date.now(),nick:''}; watchers.set(c,w);
          c.on('data',m=>{ w.t=Date.now(); if(m&&m.pres) w.nick=String(m.pres.nick||'').slice(0,12); });
          c.on('open',send);
          c.on('close',()=>watchers.delete(c)); c.on('error',()=>watchers.delete(c));
          return;
        }
        // すでに別の相手と対戦中なら断る
        if(conn&&conn.open&&fresh()&&c.peer!==conn.peer){
          c.on('open',()=>{ c.send({t:'full'}); setTimeout(()=>c.close(),800); });
          return;
        }
        const old=conn; conn=c; other=null; wire(c);
        if(old) old.close();
      });
    }else{
      try{
        await new Promise((resolve,reject)=>{
          let joined=false;
          const timer=setTimeout(()=>reject(fail('相手につながりませんでした。回線を変えて、もう一度試してください。')),15000);
          peer.on('error',e=>{ if(!joined){ clearTimeout(timer); reject(explain(e)); } });
          const dial=()=>{
            if(left||peer.destroyed) return;
            if(peer.disconnected){ revive(); return; }
            const old=conn, c=peer.connect(hostId,{reliable:true,metadata:{role:role}}); conn=c;
            if(old) old.close();
            wire(c,()=>{ joined=true; clearTimeout(timer); resolve(); },
                   ()=>{ clearTimeout(timer); reject(fail(role==='watch'?'この部屋は観戦の人数がいっぱいです。':'その部屋は対戦中です。「番号で観戦」なら試合を見られます。')); });
          };
          dial();
          redial=()=>{ if(joined) dial(); };
        });
      }catch(e){ close(); throw e; }
    }

    return {
      presence(patch){
        for(const k in patch){ if(patch[k]===null) delete mine[k]; else mine[k]=patch[k]; }
        send(); return Promise.resolve();
      },
      peers(){
        const list=[{peer:'me',presence:mine,sameTab:true,kind:'viewer'}];
        if(role==='watch'){
          if(live(game)) for(const k of ['host','guest']) if(game[k]) list.push({peer:game[k].id,presence:game[k].pres,sameTab:false,kind:'viewer'});
          return list;
        }
        watchers.forEach((w,c)=>{ if(c.open&&live(w)) list.push({peer:'w-'+c.connectionId,presence:{v:1,role:'watch',nick:w.nick},sameTab:false,kind:'viewer'}); });
        if(fresh()) list.push({peer:other.id,presence:other.presence,sameTab:false,kind:'viewer'});
        return list;
      },
      leave(){ close(); return Promise.resolve(); }
    };
  }

  // 公開ページには「待っている部屋の一覧」は無い（番号で参加する）
  window.publicRoom={presence:()=>Promise.resolve(), onPeers(fn){ fn({peers:[]}); return ()=>{}; }, join:join};
})();

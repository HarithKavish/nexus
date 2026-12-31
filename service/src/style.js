// Colours are the ecosystem's own (harithkavish.com/style.css), copied so this page loads no
// other site's code.
export const STYLE = `
:root{color-scheme:light dark;--bg:light-dark(#f4f9fb,#0b1014);--surface:light-dark(#fff,#121a1f);--text:light-dark(#182028,#eef2f4);--muted:light-dark(#5a646d,#a4afb6);--border:light-dark(#18202833,#ffffff33);--accent:light-dark(#123f50,#cedfe6);--on-accent:light-dark(#fff,#0b1014);--bad:light-dark(#a3212b,#ff9d9d);--good:light-dark(#1a6340,#8fdcb0);--warn:light-dark(#7a4b00,#f2c46d)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:1rem/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
header,main{max-width:62rem;margin:auto;padding:1rem}header{display:flex;justify-content:space-between;align-items:center}
.brand{display:flex;gap:.6rem;align-items:center;font-weight:650;color:inherit;text-decoration:none}a{color:var(--accent)}
h1,h2,h3,p{margin:0}h1{font-size:1.7rem;line-height:1.25}h2{font-size:1.25rem}h3{font-size:1.05rem}section{margin-block:1.75rem;display:grid;gap:.9rem}
.card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:1.1rem;display:grid;gap:.9rem}.alert{border:2px solid var(--bad)}
ul{list-style:none;margin:0;padding:0}ul:not(.card){display:grid;gap:.9rem}
.row{display:flex;flex-wrap:wrap;gap:.75rem;justify-content:space-between;align-items:center}.row>div:first-child{flex:1 1 16rem}.row>details{flex:1}
.row>.actions,.actions{flex:0 1 auto;display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
.muted{color:var(--muted);font-size:.92rem}.stack{display:grid;gap:.5rem;padding-top:.8rem;max-width:34rem}.card.stack{padding-top:1.1rem;max-width:none}
label{font-weight:600}input,select{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--muted);border-radius:9px;padding:.6rem .7rem;width:100%;min-height:44px}
button,.button{font:inherit;font-weight:600;min-height:44px;padding:.5rem .95rem;border-radius:9px;border:1px solid var(--border);background:transparent;color:var(--text);cursor:pointer;display:inline-flex;align-items:center;text-decoration:none}
.stack button{justify-self:start;margin-top:.4rem}button.main,.button.main{background:var(--accent);color:var(--on-accent);border-color:transparent}button.danger{color:var(--bad);border-color:currentColor}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}summary{cursor:pointer;font-weight:600;min-height:44px;display:list-item;align-content:center}
.tag{font-size:.82rem;font-weight:600}.good{color:var(--good)}.bad{color:var(--bad)}.warn{color:var(--warn)}
pre{white-space:pre-wrap;background:var(--bg);border:1px solid var(--border);border-radius:9px;padding:.9rem;margin:0;user-select:all}
.scroll{overflow-x:auto;background:var(--surface);border:1px solid var(--border);border-radius:14px}table{border-collapse:collapse;width:100%;font-size:.92rem}th,td{text-align:start;padding:.6rem .8rem;border-bottom:1px solid var(--border);vertical-align:top}th,td{overflow-wrap:break-word}td:first-child{white-space:nowrap}td:nth-child(4){min-width:12rem}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
`;

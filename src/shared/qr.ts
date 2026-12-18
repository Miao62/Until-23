// Fixed version 5-L QR, byte mode. Up to 106 bytes including the fragment.
function mul(a: number,b: number) {
  let v=0
  while (b) {
    if (b&1) v^=a
    b>>=1
    a<<=1
    if (a>=256) a^=0x11d
  }
  return v
}
function encode(url: string) {
  const data=new TextEncoder().encode(url)
  if (data.length>106) throw Error('链接过长')
  const code=new Uint8Array(134)
  code[0]=64|(data.length>>4)
  code[1]=data.length<<4
  let p=1
  for (const b of data) {
    code[p++]|=b>>4
    code[p]=b<<4
  }
  for (let i=p+1;i<108;i++) code[i]=(i-p)%2 ? 236 : 17
  // One block of 108 data bytes and 26 Reed-Solomon parity bytes.
  const g=new Uint8Array(27)
  g[0]=1
  for (let i=0,x=1;i<26;i++,x=mul(x,2))
    for (let j=i+1;j>0;j--) g[j]^=mul(g[j-1],x)
  const tmp=code.slice()
  for (let i=0;i<108;i++) {
    const c=tmp[i]
    for (let j=0;j<=26;j++) tmp[i+j]^=mul(g[j],c)
  }
  code.set(tmp.subarray(108),108)
  return code
}
export function matrix(url:string,mask:number) {
  const bytes=encode(url)
  const cells=Array.from({length:37},()=>new Int8Array(37).fill(-1))
  const set=(x:number,y:number,on:boolean)=>{cells[y][x]=Number(on)}
  for(let i=0;i<37;i++){set(6,i,i%2===0);set(i,6,i%2===0)}
  for(let k=0;k<3;k++) {
    for(let i=-4;i<=4;i++) for(let j=-4;j<=4;j++) {
      const x=(k===1?33:3)+i,y=(k===2?33:3)+j
      const d=Math.max(Math.abs(i),Math.abs(j))
      if(x>=0&&x<37&&y>=0&&y<37)set(x,y,d!==4&&d!==2)
    }
  }
  for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++)
    set(30+i,30+j,Math.max(Math.abs(i),Math.abs(j))!==1)
  let f=8|mask,r=f
  for(let i=0;i<10;i++) r=(r<<1)^((r>>9)*0x537)
  f=((f<<10)|r)^0x5412
  for(let i=0;i<15;i++) {
    const v=!!((f>>i)&1)
    if(i<8)set(8,i<6?i:i+1,v);else set(i===8?7:14-i,8,v)
    if(i<8)set(36-i,8,v);else set(8,22+i,v)
  }
  set(8,29,true)
  let bit=0,up=true
  for(let col=36;col>0;col-=2) {
    if(col===6)col--
    for(let i=0;i<37;i++)for(let dx=0;dx<2;dx++) {
      const x=col-dx,y=up?36-i:i
      if(cells[y][x]!==-1)continue
      const v=bit<1072&&!!((bytes[bit>>3]>>(7-bit%8))&1)
      const m=mask===0?(x+y)%2:mask===1?y%2:mask===2?x%3:(x+y)%3
      set(x,y,v!==(m===0));bit++
    }
    up=!up
  }
  return cells
}
function score(a:Int8Array[]) {
  let n=0
  for(let i=0;i<37;i++)for(let k=0;k<2;k++) {
    let run=0,bits=0,prev=-1
    for(let j=0;j<37;j++) {
      const v=k===0?a[i][j]:a[j][i]
      run=v===prev?run+1:1;prev=v
      if(run>=5)n+=run===5?3:1
      bits=((bits<<1)|v)&2047
      if(bits===0x5d0||bits===0x05d)n+=40
      if(!k&&i&&j&&a[i-1][j]===v&&a[i][j-1]===v&&a[i-1][j-1]===v)n+=3
    }
  }
  return n
}
export function qrPath(url:string) {
  const best=[0,1,2,3].map(mask=>matrix(url,mask)).sort((a,b)=>score(a)-score(b))[0]
  let path=''
  best.forEach((row,y)=>row.forEach((v,x)=>{if(v)path+='M'+(x+4)+' '+(y+4)+'h1v1h-1z'}))
  return path
}

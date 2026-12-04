self.onmessage = ({data:{id,pcm}}) => {
  const levels=[]; let input;
  const first=new Float32Array(Math.ceil(pcm.length/128)*2);
  for(let i=0;i<pcm.length;i+=128){let lo=0,hi=0;for(let j=i;j<Math.min(i+128,pcm.length);j++){lo=Math.min(lo,pcm[j]);hi=Math.max(hi,pcm[j]);}first[i/64]=lo;first[i/64+1]=hi;}
  levels.push(first);input=first;
  while(input.length>512){const next=new Float32Array(Math.ceil(input.length/4)*2);for(let i=0;i<input.length;i+=4){next[i/2]=Math.min(input[i],input[i+2]??0);next[i/2+1]=Math.max(input[i+1],input[i+3]??0);}levels.push(next);input=next;}
  self.postMessage({id,levels},levels.map(x=>x.buffer));
};

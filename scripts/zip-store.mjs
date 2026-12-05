const MAX_ENTRIES=128,MAX_BYTES=512*1024*1024;
const table=(()=>{const values=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;values[n]=c>>>0;}return values;})();
function crc32(data){let crc=0xffffffff;for(const byte of data)crc=table[(crc^byte)&0xff]^(crc>>>8);return (crc^0xffffffff)>>>0;}
function u16(buffer,offset,value){buffer.writeUInt16LE(value,offset);}function u32(buffer,offset,value){buffer.writeUInt32LE(value>>>0,offset);}

/** Build a bounded store-only ZIP archive, avoiding a platform zip binary. */
export function createZip(entries){
  if(!Array.isArray(entries)||entries.length<1||entries.length>MAX_ENTRIES)throw new RangeError(`ZIP must contain 1–${MAX_ENTRIES} files`);
  const local=[],central=[];let offset=0,total=0;
  for(const entry of entries){
    const name=String(entry?.name??'');if(!name||name.length>240||name.includes('..')||/[\\/:\0]/.test(name))throw new TypeError('ZIP entry name is invalid');
    const filename=Buffer.from(name,'utf8'),data=Buffer.from(entry.data??[]);total+=data.length;if(total>MAX_BYTES)throw new RangeError('ZIP content exceeds the 512 MiB limit');
    const crc=crc32(data),head=Buffer.alloc(30);u32(head,0,0x04034b50);u16(head,4,20);u16(head,6,0x0800);u16(head,8,0);u16(head,10,0);u16(head,12,0x21);u32(head,14,crc);u32(head,18,data.length);u32(head,22,data.length);u16(head,26,filename.length);u16(head,28,0);
    local.push(head,filename,data);
    const dir=Buffer.alloc(46);u32(dir,0,0x02014b50);u16(dir,4,20);u16(dir,6,20);u16(dir,8,0x0800);u16(dir,10,0);u16(dir,12,0);u16(dir,14,0x21);u32(dir,16,crc);u32(dir,20,data.length);u32(dir,24,data.length);u16(dir,28,filename.length);u16(dir,30,0);u16(dir,32,0);u16(dir,34,0);u16(dir,36,0);u32(dir,38,0);u32(dir,42,offset);
    central.push(dir,filename);offset+=head.length+filename.length+data.length;
  }
  const directorySize=central.reduce((sum,part)=>sum+part.length,0),end=Buffer.alloc(22);u32(end,0,0x06054b50);u16(end,4,0);u16(end,6,0);u16(end,8,entries.length);u16(end,10,entries.length);u32(end,12,directorySize);u32(end,16,offset);u16(end,20,0);
  const output=Buffer.concat([...local,...central,end]);if(output.length>MAX_BYTES)throw new RangeError('ZIP output exceeds the 512 MiB limit');return output;
}

export const zipStoreLimits=Object.freeze({maxEntries:MAX_ENTRIES,maxBytes:MAX_BYTES});

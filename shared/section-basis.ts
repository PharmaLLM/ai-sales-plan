import type { Citation } from "./evidence.js";
import type { Dependency } from "./project.js";

type RecordVersion = Dependency & {status:string; stale?:boolean; blocked?:boolean; unavailable?:boolean};
export type SectionBasis = {
  records: Dependency[];
  specs: Record<string,string>;
  documents: string[];
};
type Body = {
  sections: {citations?:Citation[]}[];
  productSpecs?: Record<string,string>;
  sectionBases?: Record<number,SectionBasis>;
};

export function sectionBasis(records:Dependency[],specs:Record<string,string>,citations:Citation[]):SectionBasis {
  return {records:records.map(({id,revision})=>({id,revision})),specs,
    documents:[...new Set(citations.map(c=>c.versionId))].sort()};
}

export function sectionChanges(body:Body,records:RecordVersion[]) {
  const byId=new Map(records.map(r=>[r.id,r]));
  const changes:{index:number;reason:string}[]=[];
  for(const [key,basis] of Object.entries(body.sectionBases??{})){
    const index=Number(key);
    const reasons:string[]=[];
    for(const dep of basis.records){
      const r=byId.get(dep.id);
      if(!r || r.stale || r.blocked || r.unavailable || r.status!=="confirmed")
        reasons.push("专业对象 "+dep.id.slice(0,8)+" 已失效或待确认");
      else if(r.revision!==dep.revision) reasons.push("专业对象 "+dep.id.slice(0,8)+" r"+dep.revision+" → r"+r.revision);
    }
    for(const [id,spec] of Object.entries(basis.specs))
      if(body.productSpecs?.[id]!==spec)reasons.push("产品 "+id.slice(0,8)+" 的参数版本变化");
    const current=sectionBasis([],{},body.sections[index].citations??[]);
    if(current.documents.join()!==basis.documents.join())reasons.push("原文版本变化");
    if(reasons.length)changes.push({index,reason:"第"+(index+1)+"章需复核："+reasons.join("，")});
  }
  return changes;
}

'use strict';

const SerialChart=(()=>{
  const palette=['#4ad9ff','#ffcb55','#84ed8b','#ff818f','#bd9bff','#ff924d','#62e8ca','#fb89d5',
    '#a8ccff','#dbef68','#ffa8a8','#88b0ff','#fff5c7','#62bd99','#ef96ff','#e5eef8'];
  const color=index=>palette[index]||'hsl('+((index*137)%360)+' 78% 70%)';
  function element(tag,attrs,label){
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    if(label!==undefined) node.textContent=label;
    return node;
  }
  function bounds(series) {
    let min=Infinity,max=-Infinity;
    for(const line of series) for(const n of line.values){
      if(n==null) continue;
      min=Math.min(n,min);
      max=Math.max(n,max);
    }
    if(!Number.isFinite(min)) return [-1,1];
    const span=max-min||Math.abs(max)||1;
    const scale=10**Math.floor(Math.log10(span));
    if(!scale || !Number.isFinite(min/scale) || Math.max(Math.abs(min),Math.abs(max))/scale>1e12) return [Math.min(min,0),Math.max(max,1)];
    const tick=[0.1,0.2,0.25,0.5,1,2,5].find(n=>n*scale>=span/5)*scale;
    return [Math.floor((min-span*.05)/tick)*tick,Math.ceil((max+span*.05)/tick)*tick];
  }
  function create(host,group) {
    const figure=document.createElement('figure');
    const caption=document.createElement('figcaption');
    caption.textContent=group.name+'  /  '+group.unit;
    const svg=element('svg',{role:'img','aria-label':caption.textContent});
    figure.append(caption,svg);
    host.append(figure);
    return {figure,svg};
  }
  const tick=n=>Math.abs(n)>=1e6?n.toExponential(2):String(Number(n.toPrecision(5)));
  function render(plot,rows,series,start,end,locked,unit) {
    const {svg,figure}=plot;
    const width=figure.clientWidth,height=figure.clientHeight;
    const left=width<550?57:76, top=32, right=width-20,bottom=height-27;
    const cols=width<550?(end>1e6 || end-start<10?2:4):8;
    const divisions=height>350?8:4;
    const [lo,hi]=locked||bounds(series);
    const x=t=>left+(t-start)/(end-start)*(right-left);
    const y=n=>bottom-(n-lo)/(hi-lo)*(bottom-top);
    Object.assign(plot,{lo,hi,x,left,right,start,end});
    svg.setAttribute('viewBox','0 0 '+width+' '+height);
    svg.dataset.ymin=lo;
    svg.dataset.ymax=hi;
    svg.dataset.start=start;
    svg.dataset.end=end;
    const view=document.createDocumentFragment();
    const grid=['',''];
    for(let i=0;i<=cols*4;i++){
      const pos=left+(right-left)*i/(4*cols);
      grid[Number(i%4===0)]+='M'+pos+' '+top+'V'+bottom;
      if(i%4===0){
        const t=start+(end-start)*i/(4*cols);
        const label=(t/1000).toFixed(end-start<10?5:end-start<1000?3:2);
        view.append(element('text',{x:pos,y:height-8,'text-anchor':i===cols*4?'end':'middle'},label));
      }
    }
    for(let i=0;i<=divisions*4;i++){
      const pos=bottom-(bottom-top)*i/(4*divisions);
      grid[Number(i%4===0)]+='M'+left+' '+pos+'H'+right;
      if(i%4===0) view.append(element('text',{x:left-8,y:pos+4,'text-anchor':'end'},tick(lo+(hi-lo)*i/(4*divisions))));
    }
    view.append(element('text',{x:right,y:19,'text-anchor':'end'},'时间 / s'),
      element('path',{d:grid[0],stroke:'#121c24'}),element('path',{d:grid[1],stroke:'#293741'}));
    if(lo<0 && hi>0) view.append(element('path',{d:'M'+left+' '+y(0)+'H'+right,stroke:'#536675'}));
    const clip=element('clipPath',{id:'clip-'+unit});
    clip.append(element('rect',{x:left,y:top,width:right-left,height:bottom-top}));
    const layer=element('g',{'clip-path':'url(#clip-'+unit+')'});
    view.append(clip,layer);
    const xs=rows.map(row=>x(row.t_ms).toFixed(2));
    for(const {key,index,values,dashed} of series){
      let path='',dots='';
      for(let i=0;i<values.length;i++){
        if(values[i]==null) continue;
        const point=xs[i]+' '+y(values[i]).toFixed(2);
        path+=(values[i-1]==null?'M':'L')+point;
        if(values[i-1]==null && values[i+1]==null) dots+='M'+point+'h0.01';
      }
      if(!path) continue;
      layer.append(element('path',{d:path,stroke:color(index),'data-series':key,
        'stroke-dasharray':dashed?'6 4':'none'}));
      if(dots) layer.append(element('path',{d:dots,stroke:color(index),'stroke-width':5,'stroke-linecap':'round'}));
    }
    plot.cursor=element('line',{y1:top,y2:bottom,stroke:'#cedbe4','stroke-dasharray':'3 4'});
    view.append(plot.cursor);
    svg.replaceChildren(view);
  }
  return {create,render,color};
})();
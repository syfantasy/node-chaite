import{d as N,aA as Me,a as S,bn as Ne,bq as Ee,cz as He,br as qe,cA as je,bF as Je,bs as Ke,cB as We,cs as Ye,aB as Ge,ae as w,af as j,aH as T,ad as ie,aI as Xe,o as l,c as C,b as v,a6 as Qe,I as re,a4 as b,aF as G,aQ as Ze,a5 as k,O as P,B as le,cC as et,cu as tt,bD as rt,V as lt,b1 as at,aD as ae,ai as fe,h as M,N as g,aU as ot,aY as Y,ag as he,R as it,aR as st,aW as nt,al as H,aX as dt,bY as ct,aZ as Z,K as ee,w as I,e as F,u as L,t as te,g as K,P as ut,l as se,M as ft,j as ht}from"./index-DbiID6rg.js";import{C as me,a as mt}from"./CheckboxGroup-4VSgfjyA.js";import{F as vt}from"./Form-CHkdRTwi.js";import{F as W}from"./FormItem-CXgs5Scy.js";var bt=N({name:"Search",render(){return(()=>{const e=Me("5f7b1a43863de7ad");return e[0]||(e[0]=S("svg",{version:"1.1",xmlns:"http://www.w3.org/2000/svg",viewBox:"0 0 512 512",style:"enable-background: new 0 0 512 512"},[S("path",{d:`M443.5,420.2L336.7,312.4c20.9-26.2,33.5-59.4,33.5-95.5c0-84.5-68.5-153-153.1-153S64,132.5,64,217s68.5,153,153.1,153
  c36.6,0,70.1-12.8,96.5-34.2l106.1,107.1c3.2,3.4,7.6,5.1,11.9,5.1c4.1,0,8.2-1.5,11.3-4.5C449.5,437.2,449.7,426.8,443.5,420.2z
   M217.1,337.1c-32.1,0-62.3-12.5-85-35.2c-22.7-22.7-35.2-52.9-35.2-84.9c0-32.1,12.5-62.3,35.2-84.9c22.7-22.7,52.9-35.2,85-35.2
  c32.1,0,62.3,12.5,85,35.2c22.7,22.7,35.2,52.9,35.2,84.9c0,32.1-12.5,62.3-35.2,84.9C279.4,324.6,249.2,337.1,217.1,337.1z`})],-1))})()}});function gt(e){const{fontWeight:i,fontSizeLarge:o,fontSizeMedium:s,fontSizeSmall:f,heightLarge:t,heightMedium:m,borderRadius:n,cardColor:p,tableHeaderColor:d,textColor1:y,textColorDisabled:c,textColor2:r,textColor3:z,borderColor:A,hoverColor:h,closeColorHover:_,closeColorPressed:O,closeIconColor:D,closeIconColorHover:V,closeIconColorPressed:a}=e;return{...We,itemHeightSmall:m,itemHeightMedium:m,itemHeightLarge:t,fontSizeSmall:f,fontSizeMedium:s,fontSizeLarge:o,borderRadius:n,dividerColor:A,borderColor:A,listColor:p,headerColor:Ye(p,d),titleTextColor:y,titleTextColorDisabled:c,extraTextColor:z,extraTextColorDisabled:c,itemTextColor:r,itemTextColorDisabled:c,itemColorPending:h,titleFontWeight:i,closeColorHover:_,closeColorPressed:O,closeIconColor:D,closeIconColorHover:V,closeIconColorPressed:a}}const pt=Ne({name:"Transfer",common:Ke,peers:{Checkbox:Je,Scrollbar:je,Input:qe,Empty:He,Button:Ee},self:gt}),J=Ge("n-transfer");var xt=w("transfer",`
 width: 100%;
 font-size: var(--n-font-size);
 height: 300px;
 display: flex;
 flex-wrap: nowrap;
 word-break: break-word;
`,[j("disabled",[w("transfer-list",[w("transfer-list-header",[T("title",`
 color: var(--n-header-text-color-disabled);
 `),T("extra",`
 color: var(--n-header-extra-text-color-disabled);
 `)])])]),w("transfer-list",`
 flex: 1;
 min-width: 0;
 height: inherit;
 display: flex;
 flex-direction: column;
 background-clip: padding-box;
 position: relative;
 transition: background-color .3s var(--n-bezier);
 background-color: var(--n-list-color);
 `,[j("source",`
 border-top-left-radius: var(--n-border-radius);
 border-bottom-left-radius: var(--n-border-radius);
 `,[T("border","border-right: 1px solid var(--n-divider-color);")]),j("target",`
 border-top-right-radius: var(--n-border-radius);
 border-bottom-right-radius: var(--n-border-radius);
 `,[T("border","border-left: none;")]),T("border",`
 padding: 0 12px;
 border: 1px solid var(--n-border-color);
 transition: border-color .3s var(--n-bezier);
 pointer-events: none;
 border-radius: inherit;
 position: absolute;
 left: 0;
 right: 0;
 top: 0;
 bottom: 0;
 `),w("transfer-list-header",`
 min-height: var(--n-header-height);
 box-sizing: border-box;
 display: flex;
 padding: 12px 12px 10px 12px;
 align-items: center;
 background-clip: padding-box;
 border-radius: inherit;
 border-bottom-left-radius: 0;
 border-bottom-right-radius: 0;
 line-height: 1.5;
 transition:
 border-color .3s var(--n-bezier),
 background-color .3s var(--n-bezier);
 `,[ie("> *:not(:first-child)",`
 margin-left: 8px;
 `),T("title",`
 flex: 1;
 min-width: 0;
 line-height: 1.5;
 font-size: var(--n-header-font-size);
 font-weight: var(--n-header-font-weight);
 transition: color .3s var(--n-bezier);
 color: var(--n-header-text-color);
 `),T("button",`
 position: relative;
 `),T("extra",`
 transition: color .3s var(--n-bezier);
 font-size: var(--n-extra-font-size);
 margin-right: 0;
 white-space: nowrap;
 color: var(--n-header-extra-text-color);
 `)]),w("transfer-list-body",`
 flex-basis: 0;
 flex-grow: 1;
 box-sizing: border-box;
 position: relative;
 display: flex;
 flex-direction: column;
 border-radius: inherit;
 border-top-left-radius: 0;
 border-top-right-radius: 0;
 `,[w("transfer-filter",`
 padding: 4px 12px 8px 12px;
 box-sizing: border-box;
 transition:
 border-color .3s var(--n-bezier),
 background-color .3s var(--n-bezier);
 `),w("transfer-list-flex-container",`
 flex: 1;
 position: relative;
 `,[w("scrollbar",`
 position: absolute;
 left: 0;
 right: 0;
 top: 0;
 bottom: 0;
 height: unset;
 `),w("empty",`
 position: absolute;
 left: 50%;
 top: 50%;
 transform: translateY(-50%) translateX(-50%);
 `),w("transfer-list-content",`
 padding: 0;
 margin: 0;
 position: relative;
 `,[w("transfer-list-item",`
 padding: 0 12px;
 min-height: var(--n-item-height);
 display: flex;
 align-items: center;
 color: var(--n-item-text-color);
 position: relative;
 transition: color .3s var(--n-bezier);
 `,[T("background",`
 position: absolute;
 left: 4px;
 right: 4px;
 top: 0;
 bottom: 0;
 border-radius: var(--n-border-radius);
 transition: background-color .3s var(--n-bezier);
 `),T("checkbox",`
 position: relative;
 margin-right: 8px;
 `),T("close",`
 opacity: 0;
 pointer-events: none;
 position: relative;
 transition:
 opacity .3s var(--n-bezier),
 background-color .3s var(--n-bezier),
 color .3s var(--n-bezier);
 `),T("label",`
 position: relative;
 min-width: 0;
 flex-grow: 1;
 `),j("source","cursor: pointer;"),j("disabled",`
 cursor: not-allowed;
 color: var(--n-item-text-color-disabled);
 `),Xe("disabled",[ie("&:hover",[T("background","background-color: var(--n-item-color-pending);"),T("close",`
 opacity: 1;
 pointer-events: all;
 `)])])])])])])])]),ne=N({name:"TransferFilter",props:{value:String,placeholder:String,disabled:Boolean,onUpdateValue:{type:Function,required:!0}},setup(){const{mergedThemeRef:e,mergedClsPrefixRef:i}=G(J);return{mergedClsPrefix:i,mergedTheme:e}},render(){const{mergedTheme:e,mergedClsPrefix:i}=this;return l(),C("div",{class:b(`${i}-transfer-filter`)},[(l(),v(re,{value:this.value,onUpdateValue:this.onUpdateValue,disabled:this.disabled,placeholder:this.placeholder,theme:e.peers.Input,themeOverrides:e.peerOverrides.Input,clearable:!0,size:"small"},{"clear-icon-placeholder":()=>(l(),v(Qe,{clsPrefix:i},{default:()=>(l(),v(bt))},1032,["clsPrefix"]))},1032,["value","onUpdateValue","disabled","placeholder","theme","themeOverrides"]))],2)}}),de=N({name:"TransferHeader",props:{size:{type:String,required:!0},selectAllText:String,clearText:String,source:Boolean,onCheckedAll:Function,onClearAll:Function,title:[String,Function]},setup(e){const{targetOptionsRef:i,canNotSelectAnythingRef:o,canBeClearedRef:s,allCheckedRef:f,mergedThemeRef:t,disabledRef:m,mergedClsPrefixRef:n,srcOptionsLengthRef:p}=G(J),{localeRef:d}=Ze("Transfer");return()=>{const{source:y,onClearAll:c,onCheckedAll:r,selectAllText:z,clearText:A}=e,{value:h}=t,{value:_}=n,{value:O}=d,D=e.size==="large"?"small":"tiny",{title:V}=e;return l(),C("div",{class:b(`${_}-transfer-list-header`)},[k(()=>V&&(l(),C("div",{class:b(`${_}-transfer-list-header__title`)},[typeof V=="function"?(l(),C(P,{key:0},[k(()=>V())],64)):(l(),C(P,{key:1},[k(()=>V)],64))],2))),k(()=>y&&(l(),v(le,{class:b(`${_}-transfer-list-header__button`),theme:h.peers.Button,themeOverrides:h.peerOverrides.Button,size:D,tertiary:!0,onClick:f.value?c:r,disabled:o.value||m.value},{default:()=>f.value?A||O.unselectAll:z||O.selectAll},1032,["class","theme","themeOverrides","size","onClick","disabled"]))),k(()=>!y&&s.value&&(l(),v(le,{class:b(`${_}-transfer-list-header__button`),theme:h.peers.Button,themeOverrides:h.peerOverrides.Button,size:D,tertiary:!0,onClick:c,disabled:m.value},{default:()=>O.clearAll},1032,["class","theme","themeOverrides","size","onClick","disabled"]))),S("div",{class:b(`${_}-transfer-list-header__extra`)},[y?(l(),C(P,{key:0},[k(()=>O.total(p.value))],64)):(l(),C(P,{key:1},[k(()=>O.selected(i.value.length))],64))],2)],2)}}});const St=["onClick"],Ct=["title"];var ce=N({name:"NTransferListItem",props:{source:Boolean,label:{type:String,required:!0},value:{type:[String,Number],required:!0},disabled:Boolean,option:{type:Object,required:!0}},setup(e){const{targetValueSetRef:i,mergedClsPrefixRef:o,mergedThemeRef:s,handleItemCheck:f,renderSourceLabelRef:t,renderTargetLabelRef:m,showSelectedRef:n}=G(J),p=rt(()=>i.value.has(e.value));function d(){e.disabled||f(!p.value,e.value)}return{mergedClsPrefix:o,mergedTheme:s,checked:p,showSelected:n,renderSourceLabel:t,renderTargetLabel:m,handleClick:d}},render(){const{disabled:e,mergedTheme:i,mergedClsPrefix:o,label:s,checked:f,source:t,renderSourceLabel:m,renderTargetLabel:n}=this;return l(),C("div",{class:b([`${o}-transfer-list-item`,e&&`${o}-transfer-list-item--disabled`,t?`${o}-transfer-list-item--source`:`${o}-transfer-list-item--target`]),onClick:t?this.handleClick:void 0},[S("div",{class:b(`${o}-transfer-list-item__background`)},null,2),k(()=>t&&this.showSelected&&(l(),C("div",{class:b(`${o}-transfer-list-item__checkbox`)},[(l(),v(me,{theme:i.peers.Checkbox,themeOverrides:i.peerOverrides.Checkbox,disabled:e,checked:f},null,8,["theme","themeOverrides","disabled","checked"]))],2))),S("div",{class:b(`${o}-transfer-list-item__label`),title:et(s)},[t?(l(),C(P,{key:0},[m?(l(),C(P,{key:0},[k(()=>m({option:this.option}))],64)):(l(),C(P,{key:1},[k(()=>s)],64))],64)):(l(),C(P,{key:1},[n?(l(),C(P,{key:0},[k(()=>n({option:this.option}))],64)):(l(),C(P,{key:1},[k(()=>s)],64))],64))],10,Ct),k(()=>!t&&!e&&(l(),v(tt,{focusable:!1,class:b(`${o}-transfer-list-item__close`),clsPrefix:o,onClick:this.handleClick},null,8,["class","clsPrefix","onClick"])))],10,St)}}),ue=N({name:"TransferList",props:{virtualScroll:{type:Boolean,required:!0},itemSize:{type:Number,required:!0},options:{type:Array,required:!0},disabled:{type:Boolean,required:!0},source:Boolean},setup(){const{mergedThemeRef:e,mergedClsPrefixRef:i}=G(J),{mergedComponentPropsRef:o}=fe(),s=M(null),f=M(null),t=g(()=>o?.value?.Transfer?.renderEmpty);function m(){s.value?.sync()}function n(){const{value:d}=f;if(!d)return null;const{listElRef:y}=d;return y}function p(){const{value:d}=f;if(!d)return null;const{itemsElRef:y}=d;return y}return{mergedTheme:e,mergedClsPrefix:i,mergedRenderEmpty:t,scrollerInstRef:s,vlInstRef:f,syncVLScroller:m,scrollContainer:n,scrollContent:p}},render(){const{mergedTheme:e,options:i}=this;if(i.length===0)return this.mergedRenderEmpty?.()||(l(),v(lt,{key:1,theme:e.peers.Empty,themeOverrides:e.peerOverrides.Empty},null,8,["theme","themeOverrides"]));const{mergedClsPrefix:o,virtualScroll:s,source:f,disabled:t,syncVLScroller:m}=this;return l(),v(ae,{ref:"scrollerInstRef",theme:e.peers.Scrollbar,themeOverrides:e.peerOverrides.Scrollbar,container:s?this.scrollContainer:void 0,content:s?this.scrollContent:void 0},{default:()=>s?(l(),v(at,{key:2,ref:"vlInstRef",style:{height:"100%"},class:b(`${o}-transfer-list-content`),items:this.options,itemSize:this.itemSize,showScrollbar:!1,onResize:m,onScroll:m,keyField:"value"},{default:({item:n})=>{const{source:p,disabled:d}=this;return l(),v(ce,{source:p,key:n.value,value:n.value,disabled:n.disabled||d,label:n.label,option:n},null,8,["source","value","disabled","label","option"])}},1032,["class","items","itemSize","onResize","onScroll"])):(l(),C("div",{key:3,class:b(`${o}-transfer-list-content`)},[k(()=>i.map(n=>(l(),v(ce,{source:f,key:n.value,value:n.value,disabled:n.disabled||t,label:n.label,option:n},null,8,["source","value","disabled","label","option"]))))],2))},1032,["theme","themeOverrides","container","content"])}});function yt(e){const i=M(e.defaultValue),o=ot(Y(e,"value"),i),s=g(()=>{const a=new Map;return(e.options||[]).forEach(u=>a.set(u.value,u)),a}),f=g(()=>new Set(o.value||[])),t=g(()=>{const a=s.value,u=[];return(o.value||[]).forEach(q=>{const $=a.get(q);$&&u.push($)}),u}),m=M(""),n=M(""),p=g(()=>e.sourceFilterable||!!e.filterable),d=g(()=>{const{showSelected:a,options:u,filter:q}=e;return p.value?u.filter($=>q(m.value,$,"source")&&(a||!f.value.has($.value))):a?u:u.filter($=>!f.value.has($.value))}),y=g(()=>{if(!e.targetFilterable)return t.value;const{filter:a}=e;return t.value.filter(u=>a(n.value,u,"target"))}),c=g(()=>{const{value:a}=o;return a===null?new Set:new Set(a)}),r=g(()=>{const a=new Set(c.value);return d.value.forEach(u=>{!u.disabled&&!a.has(u.value)&&a.add(u.value)}),a}),z=g(()=>{const a=new Set(c.value);return d.value.forEach(u=>{!u.disabled&&a.has(u.value)&&a.delete(u.value)}),a}),A=g(()=>{const a=new Set(c.value);return y.value.forEach(u=>{u.disabled||a.delete(u.value)}),a}),h=g(()=>d.value.every(a=>a.disabled)),_=g(()=>{if(!d.value.length)return!1;const a=c.value;return d.value.every(u=>u.disabled||a.has(u.value))}),O=g(()=>y.value.some(a=>!a.disabled));function D(a){m.value=a??""}function V(a){n.value=a??""}return{uncontrolledValueRef:i,mergedValueRef:o,targetValueSetRef:f,valueSetForCheckAllRef:r,valueSetForUncheckAllRef:z,valueSetForClearRef:A,filteredTgtOptionsRef:y,filteredSrcOptionsRef:d,targetOptionsRef:t,canNotSelectAnythingRef:h,canBeClearedRef:O,allCheckedRef:_,srcPatternRef:m,tgtPatternRef:n,mergedSrcFilterableRef:p,handleSrcFilterUpdateValue:D,handleTgtFilterUpdateValue:V}}const kt={...he.props,value:Array,defaultValue:{type:Array,default:null},options:{type:Array,default:()=>[]},disabled:{type:Boolean,default:void 0},virtualScroll:Boolean,sourceTitle:[String,Function],selectAllText:String,clearText:String,targetTitle:[String,Function],filterable:{type:Boolean,default:void 0},sourceFilterable:Boolean,targetFilterable:Boolean,showSelected:{type:Boolean,default:!0},sourceFilterPlaceholder:String,targetFilterPlaceholder:String,filter:{type:Function,default:(e,i)=>e?~`${i.label}`.toLowerCase().indexOf(`${e}`.toLowerCase()):!0},size:String,renderSourceLabel:Function,renderTargetLabel:Function,renderSourceList:Function,renderTargetList:Function,"onUpdate:value":[Function,Array],onUpdateValue:[Function,Array],onChange:[Function,Array]};var Tt=N({name:"Transfer",props:kt,setup(e){const{mergedClsPrefixRef:i,mergedComponentPropsRef:o}=fe(e),s=he("Transfer","-transfer",xt,pt,e,i),f=st(e,{mergedSize:x=>{const{size:R}=e;if(R)return R;const{mergedSize:B}=x||{};if(B?.value)return B.value;const U=o?.value?.Transfer?.size;return U||"medium"}}),{mergedSizeRef:t,mergedDisabledRef:m}=f,n=g(()=>{const{value:x}=t,{self:{[H("itemHeight",x)]:R}}=s.value;return ct(R)}),{uncontrolledValueRef:p,mergedValueRef:d,targetValueSetRef:y,valueSetForCheckAllRef:c,valueSetForUncheckAllRef:r,valueSetForClearRef:z,filteredTgtOptionsRef:A,filteredSrcOptionsRef:h,targetOptionsRef:_,canNotSelectAnythingRef:O,canBeClearedRef:D,allCheckedRef:V,srcPatternRef:a,tgtPatternRef:u,mergedSrcFilterableRef:q,handleSrcFilterUpdateValue:$,handleTgtFilterUpdateValue:ve}=yt(e);function E(x){const{onUpdateValue:R,"onUpdate:value":B,onChange:U}=e,{nTriggerFormInput:X,nTriggerFormChange:Q}=f;R&&Z(R,x),B&&Z(B,x),U&&Z(U,x),p.value=x,X(),Q()}function be(){E([...c.value])}function ge(){E([...r.value])}function pe(){E([...z.value])}function oe(x,R){E(x?(d.value||[]).concat(R):(d.value||[]).filter(B=>B!==R))}function xe(x){E(x)}return nt(J,{targetValueSetRef:y,mergedClsPrefixRef:i,disabledRef:m,mergedThemeRef:s,targetOptionsRef:_,canNotSelectAnythingRef:O,canBeClearedRef:D,allCheckedRef:V,srcOptionsLengthRef:g(()=>e.options.length),handleItemCheck:oe,renderSourceLabelRef:Y(e,"renderSourceLabel"),renderTargetLabelRef:Y(e,"renderTargetLabel"),showSelectedRef:Y(e,"showSelected")}),{mergedClsPrefix:i,mergedDisabled:m,itemSize:n,isMounted:dt(),mergedTheme:s,filteredSrcOpts:h,filteredTgtOpts:A,srcPattern:a,tgtPattern:u,mergedSize:t,mergedSrcFilterable:q,handleSrcFilterUpdateValue:$,handleTgtFilterUpdateValue:ve,handleSourceCheckAll:be,handleSourceUncheckAll:ge,handleTargetClearAll:pe,handleItemCheck:oe,handleChecked:xe,cssVars:g(()=>{const{value:x}=t,{common:{cubicBezierEaseInOut:R},self:{borderRadius:B,borderColor:U,listColor:X,titleTextColor:Q,titleTextColorDisabled:Se,extraTextColor:Ce,itemTextColor:ye,itemColorPending:ke,itemTextColorDisabled:Te,titleFontWeight:ze,closeColorHover:Re,closeColorPressed:we,closeIconColor:Fe,closeIconColorHover:_e,closeIconColorPressed:Oe,closeIconSize:Ie,closeSize:Pe,dividerColor:Ae,extraTextColorDisabled:Ve,[H("extraFontSize",x)]:Le,[H("fontSize",x)]:$e,[H("titleFontSize",x)]:Be,[H("itemHeight",x)]:De,[H("headerHeight",x)]:Ue}}=s.value;return{"--n-bezier":R,"--n-border-color":U,"--n-border-radius":B,"--n-extra-font-size":Le,"--n-font-size":$e,"--n-header-font-size":Be,"--n-header-extra-text-color":Ce,"--n-header-extra-text-color-disabled":Ve,"--n-header-font-weight":ze,"--n-header-text-color":Q,"--n-header-text-color-disabled":Se,"--n-item-color-pending":ke,"--n-item-height":De,"--n-item-text-color":ye,"--n-item-text-color-disabled":Te,"--n-list-color":X,"--n-header-height":Ue,"--n-close-size":Pe,"--n-close-icon-size":Ie,"--n-close-color-hover":Re,"--n-close-color-pressed":we,"--n-close-icon-color":Fe,"--n-close-icon-color-hover":_e,"--n-close-icon-color-pressed":Oe,"--n-divider-color":Ae}})}},render(){const{mergedClsPrefix:e,renderSourceList:i,renderTargetList:o,mergedTheme:s,mergedSrcFilterable:f,targetFilterable:t}=this;return l(),C("div",{class:b([`${e}-transfer`,this.mergedDisabled&&`${e}-transfer--disabled`]),style:it(this.cssVars)},[S("div",{class:b(`${e}-transfer-list ${e}-transfer-list--source`)},[(l(),v(de,{source:!0,selectAllText:this.selectAllText,clearText:this.clearText,title:this.sourceTitle,onCheckedAll:this.handleSourceCheckAll,onClearAll:this.handleSourceUncheckAll,size:this.mergedSize},null,8,["selectAllText","clearText","title","onCheckedAll","onClearAll","size"])),S("div",{class:b(`${e}-transfer-list-body`)},[f?(l(),v(ne,{key:0,onUpdateValue:this.handleSrcFilterUpdateValue,value:this.srcPattern,disabled:this.mergedDisabled,placeholder:this.sourceFilterPlaceholder},null,8,["onUpdateValue","value","disabled","placeholder"])):k(()=>null),S("div",{class:b(`${e}-transfer-list-flex-container`)},[i?(l(),v(ae,{key:0,theme:s.peers.Scrollbar,themeOverrides:s.peerOverrides.Scrollbar},{default:()=>i({onCheck:this.handleChecked,checkedOptions:this.filteredTgtOpts,pattern:this.srcPattern})},1032,["theme","themeOverrides"])):(l(),v(ue,{key:1,source:!0,options:this.filteredSrcOpts,disabled:this.mergedDisabled,virtualScroll:this.virtualScroll,itemSize:this.itemSize},null,8,["options","disabled","virtualScroll","itemSize"]))],2)],2),S("div",{class:b(`${e}-transfer-list__border`)},null,2)],2),S("div",{class:b(`${e}-transfer-list ${e}-transfer-list--target`)},[(l(),v(de,{onClearAll:this.handleTargetClearAll,size:this.mergedSize,title:this.targetTitle},null,8,["onClearAll","size","title"])),S("div",{class:b(`${e}-transfer-list-body`)},[t?(l(),v(ne,{key:0,onUpdateValue:this.handleTgtFilterUpdateValue,value:this.tgtPattern,disabled:this.mergedDisabled,placeholder:this.sourceFilterPlaceholder},null,8,["onUpdateValue","value","disabled","placeholder"])):k(()=>null),S("div",{class:b(`${e}-transfer-list-flex-container`)},[o?(l(),v(ae,{key:0,theme:s.peers.Scrollbar,themeOverrides:s.peerOverrides.Scrollbar},{default:()=>o({onCheck:this.handleChecked,checkedOptions:this.filteredTgtOpts,pattern:this.tgtPattern})},1032,["theme","themeOverrides"])):(l(),v(ue,{key:1,options:this.filteredTgtOpts,disabled:this.mergedDisabled,virtualScroll:this.virtualScroll,itemSize:this.itemSize},null,8,["options","disabled","virtualScroll","itemSize"]))],2)],2),S("div",{class:b(`${e}-transfer-list__border`)},null,2)],2)],6)}});const zt={class:"w-full"},Rt={class:"flex flex-wrap items-center gap-2 mb-2"},wt={class:"flex justify-end mt-4 gap-2"},Ft=N({__name:"ToolGroupFormModal",props:{show:{type:Boolean,default:!1},editMode:{type:Boolean,default:!1},initialData:{type:Object,required:!0},availableTools:{type:Array,default:()=>[]}},emits:["update:show","submit"],setup(e,{emit:i}){const o=e,s=i,f=M(null),t=M({}),m=g(()=>[...o.availableTools,{id:"builtin:ReadForward",name:"ReadForward [内置 · 读取合并转发]"}].map(r=>({label:r.isPluginTool?`${r.name} [插件: ${r.pluginName||"Plugin"}]`:r.name,value:r.id,disabled:!1,description:r.description})));ee(()=>o.initialData,c=>{t.value=JSON.parse(JSON.stringify(c))},{immediate:!0,deep:!0}),ee(()=>o.show,c=>{c||(t.value=JSON.parse(JSON.stringify(o.initialData)))});const n=g(()=>{const c=new Map(m.value.map(r=>[r.value,r.label]));return(t.value.toolIds||[]).map(r=>({id:r,label:c.get(r)||r}))});ee(()=>t.value.toolIds,(c=[])=>{t.value.onDemandToolIds=(t.value.onDemandToolIds||[]).filter(r=>c.includes(r))},{deep:!0,immediate:!0});function p(){f.value?.validate(c=>{c||s("submit",t.value)})}const d=g({get:()=>o.show,set:c=>s("update:show",c)});function y(){s("update:show",!1)}return(c,r)=>{const z=le,A=ft;return d.value?(l(),v(A,{key:0,show:d.value,"onUpdate:show":r[6]||(r[6]=h=>d.value=h),title:e.editMode?"编辑工具组":"新建工具组",preset:"card",style:{width:"min(920px, 96vw)"},"content-style":{maxHeight:"75vh",overflowY:"auto"},"mask-closable":!1},{default:I(()=>[F(L(vt),{ref_key:"formRef",ref:f,model:t.value,"label-placement":"left","label-width":"80","require-mark-placement":"right-hanging"},{default:I(()=>[F(L(W),{label:"组名称",path:"name",rule:{required:!0,message:"请输入工具组名称"}},{default:I(()=>[F(L(re),{value:t.value.name,"onUpdate:value":r[0]||(r[0]=h=>t.value.name=h),placeholder:"请输入工具组名称"},null,8,["value"])]),_:1}),F(L(W),{label:"描述",path:"description"},{default:I(()=>[F(L(re),{value:t.value.description,"onUpdate:value":r[1]||(r[1]=h=>t.value.description=h),type:"textarea",placeholder:"请输入工具组描述",autosize:{minRows:3,maxRows:5}},null,8,["value"])]),_:1}),F(L(W),{label:"关联工具",path:"toolIds"},{default:I(()=>[F(L(Tt),{value:t.value.toolIds,"onUpdate:value":r[2]||(r[2]=h=>t.value.toolIds=h),options:m.value,filterable:"","source-title":"可选工具","target-title":"已选工具",size:"large"},null,8,["value","options"])]),_:1}),n.value.length?(l(),v(L(W),{key:0,label:"按需加载",path:"onDemandToolIds"},{default:I(()=>[S("div",zt,[S("div",Rt,[S("span",null,"已选 "+te(t.value.onDemandToolIds?.length||0)+" / "+te(n.value.length),1),F(z,{size:"tiny",onClick:r[3]||(r[3]=h=>t.value.onDemandToolIds=[...t.value.toolIds])},{default:I(()=>[...r[7]||(r[7]=[K(" 全部按需 ",-1)])]),_:1}),F(z,{size:"tiny",onClick:r[4]||(r[4]=h=>t.value.onDemandToolIds=[])},{default:I(()=>[...r[8]||(r[8]=[K(" 全部常驻 ",-1)])]),_:1})]),F(L(mt),{value:t.value.onDemandToolIds,"onUpdate:value":r[5]||(r[5]=h=>t.value.onDemandToolIds=h),class:"deferred-list"},{default:I(()=>[(l(!0),C(P,null,ut(n.value,h=>(l(),v(L(me),{key:h.id,value:h.id,label:h.label},null,8,["value","label"]))),128))]),_:1},8,["value"]),r[9]||(r[9]=S("div",{class:"mt-2 text-xs opacity-75"}," 勾选后，模型先看到工具简介，激活后才能调用。共享此组的预设都会生效。同名工具在其他组常驻时优先常驻。 ",-1))])]),_:1})):se("",!0),S("div",wt,[F(z,{onClick:y},{default:I(()=>[...r[10]||(r[10]=[K(" 取消 ",-1)])]),_:1}),F(z,{type:"primary",onClick:p},{default:I(()=>[K(te(e.editMode?"保存修改":"创建工具组"),1)]),_:1})])]),_:1},8,["model"])]),_:1},8,["show","title"])):se("",!0)}}}),At=ht(Ft,[["__scopeId","data-v-eb172710"]]);export{At as default};

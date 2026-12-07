const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

class BaseControl {
  constructor({name="",id="",label="",value="",type="text",required=false,tag="INPUT",placeholder=""}={}) {
    this.name=name; this.id=id; this.type=type; this.tagName=tag; this.required=required;
    this.disabled=false; this.labels=label?[{innerText:label,textContent:label}]:[];
    this.previousElementSibling=null; this._value=value; this.placeholder=placeholder;
    this.checked=false; this.listeners={};
  }
  get value(){return this._value;}
  set value(v){this._value=String(v);}
  getAttribute(name){return name==="placeholder"?this.placeholder:null;}
  getClientRects(){return [{}];}
  closest(){return null;}
  dispatchEvent(){return true;}
  addEventListener(type,fn){this.listeners[type]=fn;}
  checkValidity(){return true;}
}
class HTMLInputElement extends BaseControl {}
class HTMLTextAreaElement extends BaseControl {}
class HTMLSelectElement extends BaseControl {
  constructor(opts={}){super({...opts,tag:"SELECT"});this.options=opts.options||[];}
}
class FakePanel {
  constructor(){this.style={};this.removed=false;this.progress={textContent:""};this.stop={disabled:false,textContent:"",listeners:{},addEventListener(type,fn){this.listeners[type]=fn;}};}
  set innerHTML(value){this._html=value;}
  querySelector(selector){return selector==="#ffm-progress"?this.progress:this.stop;}
  remove(){this.removed=true;}
}
async function run() {
  const controls = [
    new HTMLInputElement({name:"applicantName",label:"Name of Applicant",required:true}),
    new HTMLInputElement({name:"hindiApplicant",label:"आवेदक / आवेदिका का नाम",required:true}),
    new HTMLInputElement({name:"fatherName",label:"Name of Father",required:true}),
    new HTMLInputElement({name:"guardianCustom",label:"Guardian Name",required:true}),
    new HTMLSelectElement({name:"state",label:"State",required:true,options:[{value:"",text:"Please Select"},{value:"BR",text:"Bihar"},{value:"UP",text:"Uttar Pradesh"}]})
  ];
  const panel = new FakePanel();
  const payload = {
    version:1,createdAt:Date.now(),formName:"Test form",officialLink:"https://test.example/form",
    applicant:{fullName:"Asha Kumari",fatherName:"Ramesh Kumar",mobileNumber:"9876543210",state:"Bihar"},
    answers:{},
    fields:[{key:"guardianCustom",label:"Guardian Name",autofill:"fatherName",required:true}]
  };
  const context = {
    chrome:{storage:{local:{get:async()=>({ffmPendingAutofill:payload}),remove:async()=>{}}}},
    document:{querySelectorAll:(selector)=>selector==="iframe"?[]:controls,createElement:()=>panel,body:{appendChild(){}}},
    window:{},alert(){},confirm(){return true;},Event:class Event{constructor(type,opts){this.type=type;this.bubbles=opts?.bubbles;}},
    HTMLInputElement,HTMLTextAreaElement,HTMLSelectElement,setTimeout,clearTimeout,console
  };
  vm.runInNewContext(fs.readFileSync("browser-extension/portal-autofill.js","utf8"),context);
  await new Promise(resolve=>setTimeout(resolve,4000));
  assert.equal(controls[0].value,"Asha Kumari","camelCase fullName should fill applicant name");
  assert.equal(controls[1].value,"Asha Kumari","Hindi applicant label should map to fullName");
  assert.equal(controls[2].value,"Ramesh Kumar","fatherName alias should fill father field");
  assert.equal(controls[3].value,"Ramesh Kumar","admin autofill key should map profile value");
  assert.equal(controls[4].value,"BR","select should match visible option text and set option value");
  assert.match(panel.progress.textContent,/Verified: 5/,"all values should be re-read and verified");
  assert.match(panel.progress.textContent,/Unmatched required: 0/,"all required test fields should match");
  console.log("PASS paced autofill mapping + Hindi labels + select + verification report");
}
run().catch(error=>{console.error(error);process.exitCode=1;});
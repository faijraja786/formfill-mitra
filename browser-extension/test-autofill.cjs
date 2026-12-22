const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

class BaseControl {
  constructor({name="",id="",label="",value="",type="text",required=false,tag="INPUT",placeholder=""}={}) {
    this.name=name; this.id=id; this.type=type; this.tagName=tag; this.required=required;
    this.disabled=false; this.labels=label?[{innerText:label,textContent:label}]:[];
    this.previousElementSibling=null; this._value=value; this.placeholder=placeholder;
    this.checked=false; this.listeners={}; this.events=[];
  }
  get value(){return this._value;}
  set value(v){this._value=String(v);}
  getAttribute(name){return name==="placeholder"?this.placeholder:null;}
  getClientRects(){return [{}];}
  closest(){return null;}
  dispatchEvent(event){this.events.push(event.type);return true;}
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
    new HTMLInputElement({name:"panFirst",label:"First Name as per Aadhaar",required:true}),
    new HTMLInputElement({name:"panLast",label:"Last Name / Surname as per Aadhaar",required:true}),
    new HTMLInputElement({name:"hindiApplicant",label:"आवेदक / आवेदिका का नाम",required:true}),
    new HTMLInputElement({name:"fatherName",label:"Name of Father",required:true}),
    new HTMLInputElement({name:"guardianCustom",label:"Guardian Name",required:true}),
    new HTMLInputElement({name:"motherName",label:"Mother's Name",required:true}),
    new HTMLInputElement({name:"dob",label:"Date of Birth",type:"date",required:true}),
    new HTMLSelectElement({name:"category",label:"Category",required:true,options:[{value:"",text:"Please Select"},{value:"GEN",text:"General"},{value:"OBC",text:"Other Backward Class"}]}),
    new HTMLSelectElement({name:"state",label:"State",required:true,options:[{value:"",text:"Please Select"},{value:"BR",text:"Bihar"},{value:"UP",text:"Uttar Pradesh"}]}),
    new HTMLInputElement({name:"panNumber",label:"PAN Number",required:false}),
    new HTMLInputElement({name:"fatherFirstName",label:"Father's First Name",required:false}),
    new HTMLInputElement({name:"name",label:"Father's First Name",required:false}),
    new HTMLInputElement({name:"full_name",label:"Cardholder Name",required:false}),
    new HTMLInputElement({name:"mobile",label:"UPI ID",required:false}),
    new HTMLInputElement({name:"full_name",label:"E-signature",required:false})
  ];
  const panel = new FakePanel();
  const payload = {
    version:1,createdAt:Date.now(),formName:"Test form",officialLink:"https://test.example/form",
    portalSupport:"verified_extension",autofillVerifiedForDevice:true,allowUnverifiedAttempt:false,
    applicant:{fullName:"Asha Kumari",firstName:"Asha",lastName:"Kumari",fatherName:"Ramesh Kumar",motherName:"Sita Devi",mobileNumber:"9876543210",dob:"31/01/2000",category:"OBC",state:"Bihar",panNumber:"ABCDE1234F"},
    answers:{},
    fields:[{key:"guardianCustom",label:"Guardian Name",autofill:"fatherName",required:true},{key:"first_name",label:"First Name",required:true},{key:"last_name",label:"Last Name",required:true}]
  };
  const context = {
    chrome:{storage:{local:{get:async()=>({ffmPendingAutofill:payload}),remove:async()=>{}}}},
    document:{querySelectorAll:(selector)=>selector==="iframe"?[]:controls,createElement:()=>panel,body:{appendChild(){}}},
    window:{location:{protocol:"https:",href:"https://test.example/form"}},alert(){},confirm(){return true;},Event:class Event{constructor(type,opts){this.type=type;this.bubbles=opts?.bubbles;}},
    HTMLInputElement,HTMLTextAreaElement,HTMLSelectElement,URL,setTimeout,clearTimeout,console
  };
  vm.runInNewContext(fs.readFileSync("browser-extension/portal-autofill.js","utf8"),context);
  await new Promise(resolve=>setTimeout(resolve,4000));
  assert.equal(controls[0].value,"Asha Kumari","camelCase fullName should fill applicant name");
  assert.equal(controls[1].value,"Asha","PAN first-name label with Aadhaar suffix should map by field token");
  assert.equal(controls[2].value,"Kumari","PAN last-name label with Aadhaar suffix should map by field token");
  assert.equal(controls[3].value,"Asha Kumari","Hindi applicant label should map to fullName");
  assert.equal(controls[4].value,"Ramesh Kumar","fatherName alias should fill father field");
  assert.equal(controls[5].value,"Ramesh Kumar","admin autofill key should map profile value");
  assert.equal(controls[6].value,"Sita Devi","motherName should map to mother field");
  assert.equal(controls[7].value,"2000-01-31","DD/MM/YYYY should convert to HTML date value");
  assert.equal(controls[8].value,"OBC","category select should match value");
  assert.equal(controls[9].value,"BR","select should match visible option text and set option value");
  assert.equal(controls[10].value,"","PAN number must remain untouched by Autofill");
  assert.equal(controls[11].value,"","Father's first name must never be filled with the applicant's first name");
  assert.equal(controls[12].value,"","generic HTML name attribute must not override a relative-name label");
  assert.equal(controls[13].value,"","cardholder fields must remain manual");
  assert.equal(controls[14].value,"","UPI fields must remain manual");
  assert.equal(controls[15].value,"","e-signature fields must remain manual");
  assert.ok(controls[0].events.includes("blur"),"filled controls should receive blur events");
  assert.match(panel.progress.textContent,/Verified: 10/,"all values should be re-read and verified");
  assert.match(panel.progress.textContent,/Unmatched required: 0/,"all required test fields should match");

  // Defense-in-depth: a direct/accidental script injection must not fill an
  // unverified portal unless the user explicitly consented to a test attempt.
  const blockedPayload = {...payload,portalSupport:"needs_testing",autofillVerifiedForDevice:false,allowUnverifiedAttempt:false};
  const blockedControl = new HTMLInputElement({name:"applicantName",label:"Name of Applicant",required:true});
  const blockedAlerts = [];
  const blockedContext = {
    chrome:{storage:{local:{get:async()=>({ffmPendingAutofill:blockedPayload}),remove:async()=>{}}}},
    document:{querySelectorAll:()=>[blockedControl],createElement:()=>new FakePanel(),body:{appendChild(){}}},
    window:{location:{protocol:"https:",href:"https://test.example/form"}},alert(message){blockedAlerts.push(message);},confirm(){return true;},
    Event:class Event{constructor(type,opts){this.type=type;this.bubbles=opts?.bubbles;}},
    HTMLInputElement,HTMLTextAreaElement,HTMLSelectElement,URL,setTimeout,clearTimeout,console
  };
  vm.runInNewContext(fs.readFileSync("browser-extension/portal-autofill.js","utf8"),blockedContext);
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(blockedControl.value,"","unverified portal must not receive applicant data");
  assert.match(blockedAlerts[0],/not verified/i,"unverified portal should explain why Autofill was blocked");
  console.log("PASS exact field mapping + relative-name protection + verification gate");
}
run().catch(error=>{console.error(error);process.exitCode=1;});
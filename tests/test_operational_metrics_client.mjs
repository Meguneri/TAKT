import { clientMetricsSource, workflowSection } from './helpers/client-workflows.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));

test('metrics identify app platform and public release without private context',async()=>{
  for(const [platform,android,desktop,mac,mobile] of [
    ['android',true,false,false,true],['windows',false,true,false,false],['macos',false,true,true,false],
    ['web-mobile',false,false,false,true],['web-desktop',false,false,false,false],
  ]) {
    let sent;
    const hash='sha256-'+'a'.repeat(64);
    const context=vm.createContext({window:{clearTimeout(){},setTimeout(){}},navigator:{onLine:true,userAgent:'Windows private-agent-details'},
      document:{documentElement:{dataset:{shellVersion:'0.8.135'}}},serverState:{current_user:{id:123,display_name:'Private Name'}},
      operationalMetricFlushing:false,operationalMetricFlushTimer:0,operationalMetricQueue:[{metric:'chat_open_ms',dimension:'warm',value:123}],
      packagedAndroid:android,packagedDesktop:desktop,packagedMac:mac,nativeShellDetected:android||desktop,
      clientRelease:hash,mobileLayoutPreference:{matches:mobile},requestJson:async(_path,options)=>{sent=JSON.parse(options.body);},
    });
    vm.runInContext('const getUserId = () => serverState.current_user.id;\n' + workflowSection(clientMetricsSource, "  const flushOperationalMetrics =", "  const recordOperationalMetric =")+'globalThis.flush=flushOperationalMetrics;',context);
    await context.flush();
    assert.deepEqual(sent,{samples:[{metric:'chat_open_ms',dimension:'warm',value:123}],platform,release:android||desktop?'0.8.135':hash});
    assert.ok(!JSON.stringify(sent).includes('Private'));
  }
});

test('failed metric submission retains a bounded batch for the existing retry path',async()=>{
  const samples=[{metric:'ui_render_ms',dimension:'mobile',value:70}];
  const timers=[];
  const context=vm.createContext({window:{clearTimeout(){},setTimeout:(callback,delay)=>{timers.push({callback,delay});return 1;}},
    navigator:{onLine:true,userAgent:''},document:{documentElement:{dataset:{}}},serverState:{current_user:{id:1}},
    operationalMetricFlushing:false,operationalMetricFlushTimer:0,operationalMetricQueue:[...samples],
    packagedAndroid:false,packagedDesktop:false,packagedMac:false,nativeShellDetected:false,
    clientRelease:'not-a-public-version',mobileLayoutPreference:{matches:true},requestJson:async()=>{throw Error('offline');}});
  vm.runInContext('const getUserId = () => serverState.current_user.id;\n' + workflowSection(clientMetricsSource, "  const flushOperationalMetrics =", "  const recordOperationalMetric =")+'globalThis.flush=flushOperationalMetrics;',context);
  await context.flush();
  assert.deepEqual(context.operationalMetricQueue,samples);
  assert.equal(timers[0].delay,15000);
});

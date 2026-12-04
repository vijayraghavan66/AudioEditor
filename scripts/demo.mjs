import {fixture} from './fixture.mjs';
const origin=`http://127.0.0.1:${process.env.PORT||4317}`;
const state=await (await fetch(`${origin}/api/project`)).json();
if(state.project.tracks.length||state.project.video){console.error('Demo only installs into an empty session; existing work was not changed.');process.exitCode=1;}
else{await fixture(origin,10,18);console.log('Installed 10 synthetic QA tones. This is not the villain composition.');}

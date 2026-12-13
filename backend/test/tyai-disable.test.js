const test=require('node:test');
const assert=require('node:assert/strict');
const {TyaiUsers}=require('../dist/auth/tyai');
const {JwtStrategy}=require('../dist/auth/jwt.strategy');

test('disabled CRM accounts cannot sign in or continue a delegated session', async ()=>{
  const rows=[{id:4,status:'active',role:'ADMIN'},{id:7,status:'active',role:'ADMIN'}];
  const user={
    findUnique:async ({where})=>rows.find(u=>u.id===where.id),
    updateMany:async ({where,data})=>{const u=rows.find(u=>u.id===where.id);if(u)Object.assign(u,data);},
  };
  const tyai=new TyaiUsers({user}),jwt=new JwtStrategy({get:()=> 'test'},{user});
  const claim={kind:'provision',phase:'disable',role:'ADMIN',local:'4'};
  assert.equal((await jwt.validate({sub:7,impersonatorId:4})).id,7);
  for(const local of [undefined,'4.0','0','-5','bad'])await assert.rejects(tyai.manage({...claim,local}),{status:403});
  await assert.rejects(tyai.manage({...claim,kind:'user'}),{status:403});
  assert.equal(rows[0].status,'active');
  for(let i=0;i<2;i++)assert.deepEqual(await tyai.manage(claim),{id:'4',disabled:true});
  assert.equal(rows[0].status,'disabled');
  await assert.rejects(jwt.validate({sub:4}),{status:401});
  await assert.rejects(jwt.validate({sub:7,impersonatorId:4}),{status:401});
  assert.equal((await jwt.validate({sub:7})).id,7);
});

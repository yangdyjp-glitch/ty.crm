const test = require('node:test');
const assert = require('node:assert/strict');
const {UsersController} = require('../dist/users/users.controller');
const {UsersService} = require('../dist/users/users.service');

test('module name updates only the bound CRM record and respects concurrent edits', async()=>{
  const calls=[];
  const user={updateMany:async q=>{calls.push(q);return {count:calls.length===1?1:0}}};
  const controller=new UsersController(new UsersService({user}));
  const admin={role:'ADMIN',tyaiSid:'test'};
  const body={name:' S-测试 ',previous:'测试'};
  for (const who of [{role:'ADMIN'},{...admin,impersonatorId:8},{...admin,role:'SALES'}])
    assert.throws(()=>controller.rename(who,21,body),{status:403});
  for (const extra of [{name:' '},{name:'x'.repeat(51)},{status:'disabled'},{role:'ADMIN'},{password:'x'},{username:'other'}])
    await assert.rejects(controller.rename(admin,21,{...body,...extra}),{status:400});
  await controller.rename(admin,21,body);
  assert.deepEqual(calls,[{where:{id:21,deletedAt:null,name:'测试'},data:{name:'S-测试'}}]);
  await assert.rejects(controller.rename(admin,21,body),{status:409});
});

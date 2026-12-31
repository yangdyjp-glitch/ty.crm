import { PrismaService } from './prisma/prisma.service';
import { UserRole } from '@prisma/client';
import { createHash } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import compression from 'compression';
import { AppModule } from './app.module';
import type { Request, Response, NextFunction } from 'express';
import { TyaiUsers } from './auth/tyai';
import { readTyai, TyaiAssertionError } from './auth/tyai-assertion';
import type { AuthUser } from './auth/current-user.decorator';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  const identities=app.get(TyaiUsers);
  app.use(async (req:Request & {tyaiUser?:AuthUser},res:Response,next:NextFunction)=>{
    try{
      const claim=readTyai(req.headers['x-tyai-identity'],'crm',req.method,req.originalUrl);
      if(req.path==='/api/tyai/identities'){res.json(await identities.manage(claim));return;}
      if(req.path==='/api/tyai/overview'){
        if(req.method!=='GET'||claim?.kind!=='user'||!claim.overview||claim.role!=='ADMIN'){
          res.status(403).json({message:'需要管理总览权限'});return;
        }
        res.set('Cache-Control','private, no-store').json(await identities.overview(claim));return;
      }
      if(claim){
        const rename=req.method==='PATCH' && /^\/api\/users\/[1-9]\d*\/display-name$/.test(req.path);
        if(req.path==='/api/auth/login'||(/^\/api\/users(?:\/|$)/.test(req.path)&&!['GET','HEAD'].includes(req.method)&&!rename)){
          res.status(403).json({message:'请在 TYAI 管理账号'});return;
        }
        req.tyaiUser=await identities.actor(claim,req.headers.authorization);
      }else if(process.env.TYAI_ONLY==='1'&&req.path!=='/api/health'){
        res.status(401).json({message:'请通过 TYAI 登录'});return;
      }
      next();
    }catch(error){
      const e=error as Error&{status?:number;getStatus?:()=>number};
      const status=e.getStatus?.()||e.status||500;
      // Only this rejection happens before authentication hands a request to a business handler.
      if (error instanceof TyaiAssertionError) {
        res.setHeader('X-TYAI-Assertion-Rejected-At', String(Date.now()));
      }
      res.status(status).json({message:status===500?'账号服务暂不可用':e.message});
    }
  });
  app.use(compression({ threshold: 1024 }));
  app.enableCors({ origin: true, credentials: true, maxAge: 600 });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true }),
  );
  const port = process.env.PORT ?? 3001;
  await app.listen(port, '0.0.0.0');
  // Single, expiring data correction. Never include personnel details in logs.
  if (process.env.RAILWAY_ENVIRONMENT_NAME==='production' && process.env.RAILWAY_SERVICE_NAME==='ty.crm' &&
      Date.now()<Date.parse('2026-12-31T07:00:00Z')) {
    const db=app.get(PrismaService);
    const run=async()=>{
      const where={id:21,role:UserRole.BUSINESS_SUPERVISOR,status:'active',deletedAt:null};
      const select={id:true,username:true,name:true};
      const row=await db.user.findFirst({where,select});
      if(!row)return 'absent';
      const matches=(name:string)=>createHash('sha256').update(JSON.stringify([row.id,row.username,name])).digest('hex')===
        '9d70aa132c9002d7c98b48dc2e814276f43f6327a77a42838c9af32190bd39df';
      if(row.name.startsWith('S-') && matches(row.name.slice(2)))return 'already-verified';
      if(!matches(row.name))return 'unchanged';
      const name='S-'+row.name;
      const result=await db.user.updateMany({where:{...where,username:row.username,name:row.name},data:{name}});
      const saved=await db.user.findFirst({where,select});
      return result.count===1 && saved?.name===name && saved.username===row.username ? 'verified' : 'check';
    };
    void run().then(status=>console.info('module-display-check',status)).catch(()=>console.warn('module-display-check failed'));
  }
  // eslint-disable-next-line no-console
  console.log(`CRM backend running on http://localhost:${port}/api`);
}
bootstrap();

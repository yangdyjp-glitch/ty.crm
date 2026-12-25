# 矩阵 CRM - Codex 接手说明

本文件给另一台电脑上的 Codex 使用。开始改动前先读本文件，再读根目录 `CLAUDE.md`，最后按需要读相关源码文件。不要只靠搜索结果改文件；真正编辑前必须打开目标文件确认上下文。

## 项目定位

这是一个教育/留学销售 Web 后台 CRM，用于客户线索、销售跟进、订单签约、收款、退款、渠道分成、转介绍收佣和后台报表。

仓库：`https://github.com/yangdyjp-glitch/ty.crm`

主分支：`main`

部署：Railway，push 到 `main` 后自动部署。

- 后端服务 Root：`backend`
- 前端服务 Root：`frontend`
- 后端公网 API：`https://tycrm-production.up.railway.app/api`
- 前端生产环境 `VITE_API_BASE` 必须是上面这个完整地址，包含 `https://` 和 `/api`

## 技术栈

- 后端：NestJS 11 + Prisma + PostgreSQL/Supabase，Node 22
- 前端：React 19 + Ant Design v6 + Vite
- 鉴权：JWT + 全局 `JwtAuthGuard` + `RolesGuard`
- 数据库同步：Railway 后端先同步 Prisma schema，再执行 `backend/scripts/backfill-customer-names.sql` 补齐缺失的姓名，最后运行 `backfill-shared-sales.js` 补齐销售关系及历史订单归属。重复部署不会覆盖已有姓名。
- 客户称呼（`Customer.name`）用于线索识别和按渠道查重；真实姓名（`realName`）初始默认为称呼，可在有权限的客户档案或签约时修改。订单保存签约时的 `signedCustomerName`，收退款沿用该订单姓名。不要用客户的最新真实姓名重算历史订单。

## 本地目录

```text
backend/   NestJS API、Prisma schema、业务服务
frontend/  React 页面、布局、API client
CLAUDE.md  原项目上下文
CODEX.md   本文件，给 Codex 接手用
```

## 目标电脑旧代码库接手方式

如果目标电脑里的本地代码库是一个月前的旧版本，可以先手动把本文件复制到目标电脑项目根目录，然后在目标电脑的 Codex 里直接说：

```text
请先阅读项目根目录的 CODEX.md。这个本地代码库大约是一个月前的旧版本，请先从 GitHub main 同步到最新代码，再按 CODEX.md 的规则理解项目并进行后续修改。同步前先检查本地是否有未提交改动，不要覆盖用户改动。
```

如果目标电脑本地没有重要改动，可以同步远端主分支：

```text
git pull origin main
```

如果有本地改动，必须先保护本地改动，再同步。只要 `CODEX.md` 已复制过去，并明确告诉那边 Codex“先同步 main”，它就能理解项目、更新到最新代码库，然后继续修改。

## 环境变量

不要提交任何 `.env`。

后端 `backend/.env` 需要：

```text
DATABASE_URL
DIRECT_URL
JWT_SECRET
PORT
```

前端本地如需直连后端，可使用 `frontend/.env`：

```text
VITE_API_BASE=http://localhost:3001/api
```

## 常用命令

在 Windows PowerShell 中，如果 `npm` 被执行策略拦截，使用 `npm.cmd`。

```text
cd backend
npm.cmd install
npm.cmd run build
npx.cmd prisma generate
```

```text
cd frontend
npm.cmd install
npm.cmd run build
```

这个项目通常不要求本地连数据库调试。改完后至少跑受影响端的 build；涉及 Prisma schema 或后端类型时，先跑 `npx.cmd prisma generate`，再跑后端 build。

## 提交和部署流程

用户要求：以后所有改动完成后，直接线上推送部署。

默认流程：

1. 从仓库根目录操作 Git，不要在 `frontend/` 里跑 Git。
2. 改动前后都看 `git status --short --branch`。
3. 不要提交用户已有的无关改动。
4. build 检查通过后提交。
5. push 到 `main`，Railway 自动部署。

提交信息结尾按项目旧约定追加：

```text
Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
```

## 角色和权限

当前角色枚举在 `backend/prisma/schema.prisma` 的 `UserRole`：

- `ADMIN`：管理员，全权后台权限
- `MARKET`：市场，登记线索、维护个人渠道、指派负责销售
- `SALES`：销售，可登记客户、经查重确认加入共同销售，负责自己参与的客户、跟进、签约、收款、退款发起
- `BUSINESS_SUPERVISOR`：营业主管，等于市场 + 销售的界面和业务能力，但不拥有管理员审核/支付/用户管理权限
- `DOWNSTREAM_SALES`：下游销售，查看分配给自己的转介绍收佣

客户数据范围由 `backend/src/common/scope.ts` 的 `customerScopeWhere(user)` 控制：

- 管理员看全部
- 销售看 `CustomerSales` 中 `userId = user.id` 且 `removedAt = null` 的客户。`ownerUserId` 仅为旧结构兼容，不代表主销售，不得用于权限或业绩统计。
- 市场看 `enteredById = user.id`
- 营业主管看自己登记的 + 自己负责的
- 下游销售看 `downstreamSalesUserId = user.id`

新增角色或调整权限时，必须同时检查：

- 后端 `@Roles(...)`
- `customerScopeWhere`
- 前端 `frontend/src/layout/AppLayout.tsx` 菜单
- 前端页面内按钮条件
- `frontend/src/api/types.ts` 的 `ROLE_LABEL`
- 用户创建/编辑页角色选项

## 核心业务规则

- 双币种 CNY/JPY，永不折算，永不跨币种相加。
- 自获取客户默认使用获取渠道“个人渠道”，可手动改选其他渠道。新增表单与切换来源为自获取时自动选中默认渠道；编辑已有客户保留其原获取渠道。后端创建、修改、导入以及查重/加入共同销售使用一致的默认规则，只有未指定获取渠道时补默认值，不覆盖手动选项。
- 自获取历史空渠道合并使用 `backend/scripts/merge-unset-self-channel.js`：不加参数只读预览，加 `--apply` 才执行。仅补齐未删除的 SELF 客户的空获取渠道，逐客户留审计，与订单、收款、退款和分成记录核对后在同一事务中提交；不可放入每次启动流程。2026-11-17 用户批准的预览为 29 名客户、4 笔公司直收订单。
- 报表渠道统计按签约时间筛选订单，按渠道及实际订单币种汇总，单币种渠道仅一行；零分成或没有分成记录的渠道订单仍计入收入。优先用分成保存的历史渠道归属；公司净入账沿用现金账目结余口径，扣除实际已付/代扣分成及公司承担的已支付现金退款。
- 渠道统计先列人民币渠道，再列日元渠道，同币种按渠道名称排序。分成比例直接读取该渠道管理中的当前默认返佣：比例显示 `defaultCommissionRate` 的百分比，固定金额显示 `defaultCommissionAmount`，未设置时显示“—”；不按报表金额反算，不读取订单历史比例，也不改变历史分成金额。“分成已扣 / 分成未扣”是展示名称，仍包含公司已付返佣及渠道已代扣分成。
- 订单金额、收款、退款、分成都继承订单币种。
- 订单：首款必填，尾款选填，创建时生成 1 到 2 条待确认收款。
- 首款 + 尾款不等于应收时，必须填写说明。
- 退款：销售发起，管理员审核，管理员支付；退款会终止对应订单，并按比例追回佣金。
- 分成结算：管理员一步完成审核和支付。
- 账目中的“未到账”只用于已确认收款为 0 的订单；已到账但分成应付和实际已付/已扣均为 0 时显示“无返佣”，不得将零分成误判为未到账。有应付分成、已到账但尚未实际自扣时显示“未自扣”。这些状态不改变实际入账及结余金额。
- 分成结算使用 `displayStatus` 区分未到账、无返佣、未自扣、部分自扣、已自扣和部分返佣，保留原 `status` 作为工作流状态；状态筛选也按展示状态匹配。零待付金额不显示支付按钮、不计待审核提醒。已取消分成不计入未付；签约后预付的返佣，即使客户尚未到账也显示真实返佣进度。
- 已付、已代扣、已追回或有关联台账的分成及其订单不得直接删除。删除检查和软删除在同一事务中完成，不提示用户删除已经确认的收款/退款。缺失到账日期与未到账分别展示，退款的完成时间不标成收款到账时间。
- 管理员修改渠道返佣比例/固定金额时，会自动同步尚未支付、未取消、未挂起且未发生追回的公司返佣；已支付、部分支付、自扣及历史风险记录保持原快照，需人工核对。
- 修改客户渠道时，客户资料、订单资金模式和未结算分成在同一事务中联动：分成归属及计算规则使用新客户渠道的默认配置，清除原渠道的审核结果；自获取与第三方之间变更会相应生成或软删除未结算分成，不参与分成的产品仍不分成。同一渠道内的普通资料修改不改历史结算条件。
- 已收款或已完成服务的客户可由管理员在客户列表或客户详情页更正第三方渠道或切换自获取。首次保存展示全部受影响订单的结算方式、已收款和分成变更，不写库。填写原因并确认后重新校验版本，同一事务更新并记录审计。收款、交付状态保持不变。实际已付或已代扣分成、退款、台账、挂起或终止记录仍整批拦截，也不允许凭更正追溯生成代扣。零分成代收不视为已代扣。
- 核心数据使用 `deletedAt` 软删除，不做物理删除。
- 编号使用 6 位顺序号，工具函数是 `backend/src/common/util.ts` 的 `nextNo(...)`。

## 最近新增的重要功能

### 共同销售与客户查重

- 客户有多个平级负责销售，没有主次。市场、主管、管理员可多选调整；普通销售只能通过查重确认加入本人。
- `POST /customers/check-duplicate` 按规范化姓名和准确的渠道 ID 匹配。第三方与自获取渠道分别比较；渠道缺失时仅给同名弱提示，不自动合并。
- `POST /customers/:id/join-sales` 再次校验姓名及渠道，保留原编号、录入人和资料，幂等加入并通知已有销售。
- 同名同渠道仍可确认“不是同一人”，必须提交 `distinctReason`，另建档案并留审计记录。导入遇重复则跳过，不能绕过查重。
- 客户修改、分配、跟进、状态和销售阶段接口需提交读取时的 `expectedUpdatedAt`；过期返回 409，前端刷新核对后重提。
- 跟进记录包含操作人；客户详情的修改记录包含操作人、字段及前后值。销售加入/退出也留痕。
- 新订单的 `OrderSales` 固定保存签约时的全部销售；后续客户分配变动不追溯改写历史业绩。旧订单只迁移原单人归属，原未分配订单仍未分配。
- 公司、渠道、产品汇总只计一次。个人客户数和订单业绩分别全额计入每名参与销售，并显示共同部分；个人相加不是公司合计。
- 新订单、配套收款及分成在同一事务中创建；同一客户的编号分配使用行锁，避免并发撞号。
- 部署前备份数据库并用 `scripts/verify-shared-sales.js before <仓库外私有路径>` 留核对快照；部署后重跑幂等回填以补齐旧实例退出前的新记录，再运行 `after` 核对。该核对工具用于本次单销售升级，后续多人版本不要用它重新判定历史应为单人。
- 普通测试：`npm.cmd test`。真实 PostgreSQL 集成测试需显式设置 `TEST_DATABASE_URL`，只允许本机的 `crm_shared_sales_test` 一次性数据库，会清空该测试库；绝不能指向线上库。

### 营业主管

后端：

- `backend/prisma/schema.prisma`
- `backend/src/common/scope.ts`
- 各业务 controller 的 `@Roles(...)`
- `backend/src/reports/reports.service.ts`
- `backend/src/users/users.controller.ts`
- `backend/src/customers/customers.service.ts`

前端：

- `frontend/src/api/types.ts`
- `frontend/src/layout/AppLayout.tsx`
- `frontend/src/pages/Dashboard.tsx`
- `frontend/src/pages/Customers.tsx`
- `frontend/src/pages/CustomerDetail.tsx`

营业主管可以看到并使用市场和销售相关界面：客户/线索、渠道管理、订单、收款、退款、跟进。管理员专属能力仍然只给 `ADMIN`。

### 管理员代理登录

规则来源：`E:/AIJP/Compass/docs/admin-impersonation-rules.md`

后端接口：

- `POST /auth/impersonate`
- `POST /auth/stop-impersonating`
- `GET /auth/impersonation-logs`
- `GET /auth/me` 会返回 `impersonator`

关键文件：

- `backend/src/auth/auth.service.ts`
- `backend/src/auth/auth.controller.ts`
- `backend/src/auth/jwt.strategy.ts`
- `backend/src/auth/current-user.decorator.ts`
- `backend/src/auth/dto/impersonate.dto.ts`
- `backend/prisma/schema.prisma` 的 `ImpersonationLog`

规则：

- 只有管理员可以发起代理登录。
- 不能代理自己。
- 不能嵌套代理登录。
- 只能代理启用且未删除的用户。
- 代理后权限按目标用户角色计算，不继承管理员权限。
- JWT 中保存 `impersonatorId`。
- start/stop 都写 `impersonation_logs`。

前端：

- 用户管理页：`frontend/src/pages/Users.tsx`，按钮文案是“登录该账户”
- 全局横幅：`frontend/src/components/ImpersonationBanner.tsx`
- 登录状态与 Hook：`frontend/src/auth/AuthContext.ts`；Provider：`frontend/src/auth/AuthProvider.tsx`
- 日志展示：`frontend/src/pages/AuditLogs.tsx` 的“代理登录日志”标签页

## UI 规范

- 背景淡绿：`#e9f5ec`
- 主色：绿色 + 金色
- 金色线条：横线 1px，竖线 2px
- 收款金额绿色：`#16a34a`
- 退款金额红色：`#dc2626`
- 侧边栏深绿到金色渐变
- 字体：思源宋体 / Noto Serif SC；数字使用 Times New Roman 技巧，见 `frontend/src/index.css`
- 表格列宽尽量稳定，订单页固定每页 12 条，不显示每页条数选择器

## 前端注意点

- `frontend/src/api/client.ts` 对 GET 有 30 分钟内存缓存。
- 任何 POST/PUT/PATCH/DELETE 成功后会清空缓存。
- 页面内如果需要强制新鲜数据，可使用 `{ noCache: true }`。
- Prisma Decimal 到前端常是字符串，回填 `InputNumber` 前必须 `Number(...)`。
- 客户号、订单号、用户名等尽量保持可点击跳详情。
- Dashboard 统计卡片应横向填满，避免超宽屏右侧留白。

## 后端注意点

- `@Public()` 只用于登录等无需鉴权接口。
- 默认全局鉴权，不加 `@Roles` 表示任意已登录用户可访问。
- 管理员专属能力必须显式 `@Roles(UserRole.ADMIN)`。
- 涉及客户、订单、收款、退款的数据读取时，优先通过 `customerScopeWhere(user)` 限制范围。
- 不要读取、重置或修改用户密码来实现代理登录。
- 对数据库 schema 有变更时，记得 `npx.cmd prisma generate`。

## 安全边界

- 不提交密钥。
- 不物理删除核心业务数据。
- 不把代理登录做成管理员万能权限套壳。
- 不允许普通用户查看代理登录日志。
- 不允许在代理登录状态下继续切换其他用户。
- 如果原管理员账户不可用，退出代理登录应失败并要求重新登录。

## 测试清单

改权限或认证时，至少检查：

- 管理员正常登录。
- 管理员能代理启用用户。
- 管理员不能代理自己。
- 管理员不能代理停用用户。
- 代理后菜单按目标用户角色变化。
- 代理状态出现顶部横幅。
- 点击“返回我的账户”能回到管理员。
- `impersonation_logs` 有 start 和 stop。
- 销售/市场/营业主管的数据范围没有越权。
- 前端 build 和后端 build 通过。

## 当前已知本地情况

如果新电脑从 GitHub 克隆，直接以远端 `main` 为准即可。旧电脑曾经有未提交的 `.gitignore` 本地改动，不要假设它属于功能提交。

## 查询与加载性能（2026-11-17）

- Prisma 6.19.3 启用 `relationJoins`，关联列表用数据库 JOIN 一次读取，避免每个关系往返数据库。此功能仍为 Preview，升级 Prisma 后需对比实际返回结果。[官方说明](https://www.prisma.io/docs/orm/v6/prisma-client/queries/relation-queries)。本次没有修改表结构。
- 客户、订单、现金账目 `all=1` 用返回记录数作为总数，不重复 COUNT 或开启只读批次事务；分页查询仍保留总数查询。写入事务、权限和财务校验保持原规则。
- `database-options.ts` 在 URL 未显式配置时默认 `connection_limit=3`、`connect_timeout=15`；尊重已有 URL 参数。Supabase session pool 本次实测上限为 15，不要按开发机 CPU 数量自动创建大量连接；滚动部署和维护也需要连接余量。
- 报表、分成/账目仅请求当前页签；切换时重新获取，付款后同步失效现金账目。客户与签约弹窗的独立选项并行加载；只读的客户查重 POST 不再清空全部 GET 缓存，真正写入仍清空。
- API 使用压缩中间件压缩大于 1 KB 的可压缩响应，跨域预检缓存 600 秒；这不缓存业务响应或绕过身份校验。[压缩组件说明](https://expressjs.com/en/resources/middleware/compression/)。
- 只读测量：先在 backend 执行 `npm.cmd run build`，再执行 `node --env-file=.env scripts/profile-reads.js`。脚本禁止业务写入，只输出耗时、查询数、字节数和内容摘要，不输出客户数据或凭据。
- 本机直连线上数据库的单轮对比：客户 2008→580 ms（8→1 次查询），订单 1613→247 ms（8→1），收款 1201→227 ms（5→1），现金账目 1326→228 ms（9→1），分成 990→225 ms（4→1），渠道报表 1355→264 ms（6→1）。9 组结果摘要全部相同。这些是服务读取耗时，不是浏览器端响应保证，网络与冷连接会影响结果。
- 回归验证：后端 80 项通过，1 项需专用 PostgreSQL 的集成测试跳过；前端缓存回归 3 项通过。真实业务写入测试不得指向生产数据库。

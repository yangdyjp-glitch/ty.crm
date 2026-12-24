import { createElement, Suspense } from 'react'
import { warmPage } from '../pages/loaders'
import { Density } from '../components/Density'
import { Layout, Menu } from 'antd'
import { useEffect, useState } from 'react'
import type { MenuProps } from 'antd'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { ROLE_LABEL } from '../api/types'
import ImpersonationBanner from '../components/ImpersonationBanner'
import NotificationBell from '../components/NotificationBell'
import { HomeOutlined, DashboardOutlined, TeamOutlined, FileTextOutlined, WalletOutlined, AuditOutlined, AppstoreOutlined, ApartmentOutlined, BarChartOutlined, UserOutlined, HistoryOutlined, CalendarOutlined, RightOutlined } from '@ant-design/icons'
import { crmBase, inPortal } from '../portal'
import { CustomerOverviewRequests } from '../api/customerOverview'

type Item = { key: string; cn: string; en: string; roles: string[]; admin?: boolean }

const NAV: Item[] = [
  { key: '/', cn: '仪表盘', en: 'DASHBOARD', roles: ['ADMIN', 'SALES', 'MARKET', 'BUSINESS_SUPERVISOR', 'DOWNSTREAM_SALES'] },
  { key: '/customers', cn: '客户 / 线索', en: 'CUSTOMERS', roles: ['ADMIN', 'SALES', 'MARKET', 'BUSINESS_SUPERVISOR'] },
  { key: '/orders', cn: '订单 / 签约', en: 'ORDERS', roles: ['ADMIN', 'SALES', 'BUSINESS_SUPERVISOR'] },
  { key: '/payments', cn: '收款 / 退款', en: 'PAYMENTS', roles: ['ADMIN', 'SALES', 'BUSINESS_SUPERVISOR'] },
  { key: '/commissions', cn: '分成 / 账目', en: 'SETTLEMENT', roles: ['ADMIN'] },
  { key: '/products', cn: '项目管理', en: 'PRODUCTS', roles: ['ADMIN'], admin: true },
  { key: '/channels', cn: '渠道管理', en: 'CHANNELS', roles: ['ADMIN', 'MARKET', 'BUSINESS_SUPERVISOR'], admin: true },
  { key: '/reports', cn: '报表', en: 'REPORTS', roles: ['ADMIN'], admin: true },
  { key: '/users', cn: '用户管理', en: 'USERS', roles: ['ADMIN'], admin: true },
  { key: '/audit-logs', cn: '操作日志', en: 'LOGS', roles: ['ADMIN'], admin: true },
]

const icons = { DASHBOARD: DashboardOutlined, CUSTOMERS: TeamOutlined, ORDERS: FileTextOutlined, PAYMENTS: WalletOutlined, SETTLEMENT: AuditOutlined, PRODUCTS: AppstoreOutlined, CHANNELS: ApartmentOutlined, REPORTS: BarChartOutlined, USERS: UserOutlined, LOGS: HistoryOutlined }
function rowLabel(cn: string, en: string) {
  const Icon = icons[en as keyof typeof icons]
  return <><Icon aria-hidden="true" /><span>{cn}</span></>
}

export default function AppLayout() {
  const { user, logout } = useAuth()
  const loc = useLocation()
  const nav = useNavigate()
  const [overview] = useState(() => new CustomerOverviewRequests())
  useEffect(() => {
    overview.discardUnless(loc.state?.customerOverviewTicket)
  }, [loc, overview])
  useEffect(() => () => overview.discardUnless(), [overview])
  const role = user?.role ?? ''
  const displayName = user?.name || user?.username || '当前账号'
  const accountMeta = [ROLE_LABEL[role], user?.username !== displayName ? user?.username : null].filter(Boolean).join(' · ')
  const visible = NAV.filter((n) => n.roles.includes(role))
  const main = visible.filter((n) => !n.admin)
  const admin = visible.filter((n) => n.admin)

  const menuItem = (n: Item) => ({
    key: n.key, label: rowLabel(n.cn, n.en),
    onMouseEnter: () => warmPage(n.key), onFocus: () => warmPage(n.key),
  })
  const items: MenuProps['items'] = [
    ...main.map(menuItem),
    ...(admin.length
      ? [
          { type: 'divider' as const, style: { borderColor: 'rgba(255,255,255,0.18)', margin: '10px 16px' } },
          {
            type: 'group' as const,
            label: <span>管理</span>,
            children: admin.map(menuItem),
          },
        ]
      : []),
  ]

  const selected =
    NAV.map((n) => n.key)
      .filter((k) => k !== '/' && loc.pathname.startsWith(k))
      .sort((a, b) => b.length - a.length)[0] ||
    (loc.pathname === '/' ? '/' : '')

  const current = NAV.find((n) => n.key !== '/' && loc.pathname.startsWith(n.key))
  const isDetail = loc.pathname.startsWith('/customers/') || loc.pathname.startsWith('/orders/')

  return (
    <Layout style={{ height: '100%' }}>
      <Layout.Sider width={218} style={{ position: 'relative', zIndex: 2 }}>
        <div className="ty-rail-top"><div className="ty-group-brand"><img src={crmBase + '/ui/brand.svg'} alt="途洋集团" /></div><NotificationBell /></div>
        <div className="ty-badge"><div><strong>CRM</strong><span>客户管理</span></div><img src={crmBase + '/ui/module.webp'} alt="" /></div>
        <p className="ty-nav-heading">业务导航</p>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[selected]}
          items={items}
          onClick={({ key }) => nav(key)}
          style={{ background: 'transparent', borderInlineEnd: 'none' }}
        />
        <section className="ty-account" aria-label="当前账号">
          <div className="ty-account__identity">
            <span className="ty-account__avatar" aria-hidden="true">{Array.from(displayName)[0]}</span>
            <span className="ty-account__copy">
              <strong className="ty-account__name" title={displayName}>{displayName}</strong>
              <span className="ty-account__meta" title={accountMeta}>{accountMeta}</span>
            </span>
          </div>
          <div className="ty-account__tools" role="group" aria-label="账号操作">
            {inPortal && <>
              <a className="ty-account__action" href="/?view=workspace" aria-label="返回 TYAI 工作台" title="返回 TYAI 工作台">
                <span className="ty-account__icon" data-icon="home" aria-hidden="true" />工作台
              </a>
              <a className="ty-account__action" href="/account" aria-label="个人账号" title="个人账号">
                <span className="ty-account__icon" data-icon="user" aria-hidden="true" />账号
              </a>
            </>}
            <button type="button" className="ty-account__action" data-action="logout" onClick={logout} aria-label="退出登录" title="退出登录">
              <span className="ty-account__icon" data-icon="logout" aria-hidden="true" />退出
            </button>
          </div>
        </section>
      </Layout.Sider>
      <Layout>
        <ImpersonationBanner />
        <header className="ty-topbar"><div className="ty-crumb"><HomeOutlined /><span>集团工作台</span><RightOutlined />{createElement('tyai-module', null, 'CRM')}<RightOutlined /><strong>{isDetail ? (loc.pathname.startsWith('/orders/') ? '订单详情' : '客户详情') : loc.pathname === '/customers' ? '客户列表' : current?.cn || '仪表盘'}</strong></div>{user && <Density key={user.id} account={user.id} canAdjust={role === 'ADMIN'} />}<span className="ty-day"><CalendarOutlined />{new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</span></header>
        <Layout.Content className={loc.pathname === '/customers' ? undefined : 'crm-workspace'} style={{ margin: 12, padding: 16, overflow: 'auto' }}>
          <Suspense key={loc.pathname} fallback={<div className="desk-loading" role="status">正在加载页面…</div>}>
            <Outlet context={overview} />
          </Suspense>
        </Layout.Content>
      </Layout>
    </Layout>
  )
}

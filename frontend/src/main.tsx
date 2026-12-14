import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import 'antd/dist/reset.css'
import './index.css'
import './filter-menus.css'
import App from './App'
import { AuthProvider } from './auth/AuthProvider'
import { crmBase, inPortal } from './portal'

const FONT = 'var(--desk-ui)'

if (inPortal) {
  const fontSheet = document.createElement("link");
  fontSheet.rel = "stylesheet";
  fontSheet.href = "/fonts/noto-serif-sc/index.css";
  document.head.append(fontSheet);
}

const application = (
  <StrictMode>
    <ConfigProvider
      locale={zhCN}
      button={{ autoInsertSpace: false }}
      theme={{
        token: {
          colorPrimary: '#853b5b',
          colorInfo: '#853b5b',
          colorSuccess: '#10b981',
          colorWarning: '#f59e0b',
          colorError: '#ef4444',
          colorLink: '#853b5b',
          borderRadius: 6,
          fontFamily: FONT,
          fontSize: 14,
          colorBorder: '#ced8da',
          colorBorderSecondary: '#e1e7e8',
          colorTextHeading: '#0f172a',
          colorText: '#303f47',
          colorBgLayout: '#f5f7f7',
        },
        components: {
          Layout: {
            headerBg: 'transparent',
            siderBg: '#853b5b',
            bodyBg: '#f5f7f7',
            headerHeight: 56,
          },
          Card: { headerFontSize: 16 },
          Form: { itemMarginBottom: 14 },
          Table: {
            headerBg: '#f2f5f5',
            headerColor: '#4b5d66',
            borderColor: '#e1e7e8',
            cellFontSize: 14,
            cellPaddingBlock: 12,
            rowHoverBg: '#faf6f8',
          },
          Statistic: { contentFontSize: 30, titleFontSize: 14 },
          Menu: {
            itemHeight: 40,
            fontSize: 14,
            itemMarginInline: 8,
            darkItemBg: 'transparent',
            darkSubMenuItemBg: 'transparent',
            darkItemColor: 'rgba(255,255,255,0.78)',
            darkItemHoverBg: 'rgba(255,255,255,0.14)',
            darkItemHoverColor: '#ffffff',
            darkItemSelectedBg: 'rgba(255,255,255,0.22)',
            darkItemSelectedColor: '#ffffff',
          },
          Button: {
            fontWeight: 500,
            colorPrimary: '#803956',
            colorPrimaryHover: '#853b5b',
            colorPrimaryActive: '#683047',
            primaryShadow: 'none',
            borderRadius: 6,
            borderRadiusLG: 6,
            borderRadiusSM: 6,
          },
          Select: {
            borderRadius: 6,
            borderRadiusLG: 6,
            borderRadiusSM: 6,
          },
        },
      }}
    >
      <BrowserRouter basename={crmBase || '/'}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </ConfigProvider>
  </StrictMode>
)

const portalOrigin = import.meta.env.VITE_TYAI_ORIGIN
if (!inPortal && portalOrigin) {
  const target = new URL('/crm' + window.location.pathname, portalOrigin)
  target.search = window.location.search
  target.hash = window.location.hash
  window.location.replace(target.href)
} else {
  createRoot(document.getElementById('root')!).render(application)
}

import { Tabs } from 'antd'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import CustomerSearch from '../components/CustomerSearch'
import Payments from './Payments'
import Refunds from './Refunds'

export default function PaymentsAndRefunds() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const activeKey = searchParams.get('tab') === 'refunds' ? 'refunds' : 'payments'

  return (
    <Tabs
      activeKey={activeKey}
      tabBarExtraContent={<CustomerSearch value={search} onChange={setSearch} />}
      onChange={(key) => setSearchParams(key === 'refunds' ? { tab: 'refunds' } : {})}
      items={[
        { key: 'payments', label: '收款', children: <Payments search={search} /> },
        { key: 'refunds', label: '退款', children: <Refunds search={search} /> },
      ]}
    />
  )
}


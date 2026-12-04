import { SearchOutlined } from '@ant-design/icons'
import { Input } from 'antd'

export default function CustomerSearch({ value, onChange }: {
  value: string
  onChange: (value: string) => void
}) {
  return (
    <Input
      role="searchbox"
      aria-label="搜索客户"
      placeholder="搜索客户称呼、真实姓名、签约姓名或编号"
      prefix={<SearchOutlined />}
      allowClear
      value={value}
      onChange={(event) => onChange(event.target.value)}
      style={{ width: 320, maxWidth: '100%' }}
    />
  )
}

import { useEffect, useMemo, useState } from 'react'
import api from '../api'
import Modal, { ConfirmModal } from '../components/Modal'
import { formatDate, normalizeArray, toNumber } from '../utils/data'

const fmt = (n) => '$' + toNumber(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const today = () => new Date().toISOString().slice(0, 10)
const emptyForm = () => ({ kind: 'client:receivable', counterparty_id: '', date: today(), amount: '', comment: '' })
const KIND_OPTIONS = [
  { value: 'client:receivable', label: 'Клиент: нам должен' },
  { value: 'client:payable', label: 'Клиент: аванс, мы должны клиенту' },
  { value: 'supplier:payable', label: 'Поставщик: мы должны' },
  { value: 'account:receivable', label: 'Касса: деньги на старте' },
]
const rowKind = (row) => {
  if (row.counterparty_type === 'supplier') return 'supplier:payable'
  if (row.counterparty_type === 'account') return 'account:receivable'
  return `client:${row.direction || 'receivable'}`
}
const LABELS = { client: 'Клиент', supplier: 'Поставщик', account: 'Касса' }

export default function OpeningBalances() {
  const [rows, setRows] = useState([])
  const [clients, setClients] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const [accounts, setAccounts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [modal, setModal] = useState(null)
  const [form, setForm] = useState(emptyForm())
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [toDelete, setToDelete] = useState(null)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const [balances, clientsData, suppliersData, accountsData] = await Promise.all([
        api.getOpeningBalances(),
        api.getClients(),
        api.getSuppliers(),
        api.getAccounts(),
      ])
      setRows(normalizeArray(balances))
      setClients(normalizeArray(clientsData))
      setSuppliers(normalizeArray(suppliersData))
      setAccounts(normalizeArray(accountsData))
    } catch (e) {
      setError(e.message || 'Не удалось загрузить начальные остатки')
      setRows([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const clientRows = useMemo(() => rows.filter(row => rowKind(row) === 'client:receivable'), [rows])
  const advanceRows = useMemo(() => rows.filter(row => rowKind(row) === 'client:payable'), [rows])
  const supplierRows = useMemo(() => rows.filter(row => row.counterparty_type === 'supplier'), [rows])
  const cashRows = useMemo(() => rows.filter(row => row.counterparty_type === 'account'), [rows])
  const sum = (list, field) => list.reduce((total, row) => total + toNumber(row[field]), 0)

  const usedIds = useMemo(() => new Set(rows
    .filter(row => !modal?.row || row.id !== modal.row.id)
    .map(row => `${row.counterparty_type}:${row.counterparty_id}`)), [rows, modal])
  const formType = form.kind.split(':')[0]
  const counterpartyOptions = ({ client: clients, supplier: suppliers, account: accounts }[formType] || [])
    .filter(item => !usedIds.has(`${formType}:${item.id}`))

  const openCreate = () => {
    setForm(emptyForm())
    setFormError('')
    setModal({ mode: 'create' })
  }

  const openEdit = (row) => {
    setForm({
      kind: rowKind(row),
      counterparty_id: String(row.counterparty_id),
      date: String(row.date || '').slice(0, 10),
      amount: String(row.amount),
      comment: row.comment || '',
    })
    setFormError('')
    setModal({ mode: 'edit', row })
  }

  const save = async () => {
    setSaving(true)
    setFormError('')
    const [counterpartyType, direction] = form.kind.split(':')
    const payload = {
      counterparty_type: counterpartyType,
      direction,
      counterparty_id: +form.counterparty_id,
      date: form.date,
      amount: +form.amount,
      comment: form.comment,
    }
    try {
      if (modal?.mode === 'edit') await api.updateOpeningBalance(modal.row.id, payload)
      else await api.createOpeningBalance(payload)
      setModal(null)
      await load()
    } catch (e) {
      setFormError(e.message || 'Не удалось сохранить')
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    const row = toDelete
    setToDelete(null)
    try {
      await api.deleteOpeningBalance(row.id)
      await load()
    } catch (e) {
      setError(e.message || 'Не удалось удалить')
    }
  }

  const renderTable = (list, emptyText, { cash = false } = {}) => (
    <div className="table-wrapper">
      <table>
        <thead>
          <tr>
            <th>{cash ? 'Касса' : 'Контрагент'}</th>
            <th>Дата</th>
            <th>Сумма</th>
            {!cash && <th>Оплачено</th>}
            {!cash && <th>Остаток</th>}
            <th>Комментарий</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 && (
            <tr><td colSpan={cash ? 5 : 7}><div className="empty-state"><p>{emptyText}</p></div></td></tr>
          )}
          {list.map(row => (
            <tr key={row.id}>
              <td style={{ fontWeight: 600 }}>{row.counterparty_name || 'Без названия'}</td>
              <td className="td-muted td-date">{formatDate(row.date)}</td>
              <td>{fmt(row.amount)}</td>
              {!cash && <td className="td-muted">{fmt(row.paid)}</td>}
              {!cash && <td><span className={`badge ${toNumber(row.remaining) > 0.009 ? 'badge-warning' : 'badge-success'}`}>{fmt(row.remaining)}</span></td>}
              <td className="td-muted">{row.comment || '—'}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => openEdit(row)}>Изменить</button>
                {toNumber(row.payments_count) === 0 && (
                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => setToDelete(row)}>Удалить</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">Начальные остатки</div>
          <div className="page-subtitle">Деньги в кассах, долги и авансы на дату начала учёта. Это не реализации и не приходы: в прибыль, себестоимость и кассы они не попадают.</div>
        </div>
        <button className="btn btn-primary" type="button" onClick={openCreate}>+ Добавить остаток</button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? <div className="loading">Загрузка...</div> : (
        <>
          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-label">Деньги в кассах на старте</div>
              <div className="stat-value">{fmt(sum(cashRows, 'amount'))}</div>
              <div className="stat-sub">{cashRows.length} касс</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Нам должны клиенты</div>
              <div className="stat-value">{fmt(sum(clientRows, 'remaining'))}</div>
              <div className="stat-sub">начально {fmt(sum(clientRows, 'amount'))}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Авансы клиентов: мы должны</div>
              <div className="stat-value">{fmt(sum(advanceRows, 'amount'))}</div>
              <div className="stat-sub">{advanceRows.length} клиентов</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Мы должны поставщикам</div>
              <div className="stat-value">{fmt(sum(supplierRows, 'remaining'))}</div>
              <div className="stat-sub">начально {fmt(sum(supplierRows, 'amount'))}</div>
            </div>
          </div>

          <div style={{ marginTop: 20, fontWeight: 700 }}>Кассы: деньги на дату старта</div>
          {renderTable(cashRows, 'Начальных остатков касс нет', { cash: true })}

          <div style={{ marginTop: 20, fontWeight: 700 }}>Клиенты: нам должны</div>
          {renderTable(clientRows, 'Начальных долгов клиентов нет')}

          <div style={{ marginTop: 20, fontWeight: 700 }}>Клиенты: аванс, мы должны</div>
          {renderTable(advanceRows, 'Начальных авансов клиентов нет')}

          <div style={{ marginTop: 20, fontWeight: 700 }}>Поставщики: мы должны</div>
          {renderTable(supplierRows, 'Начальных долгов поставщикам нет')}

          <div className="alert alert-info" style={{ marginTop: 20 }}>
            Оплаты по начальным долгам проводятся как обычно, через «Долги»: оплата сначала закрывает начальный остаток, потом документы по порядку дат. Начальный аванс клиента уменьшает его долг так же, как обычный аванс. Остаток кассы сразу попадает в баланс кассы, в «Движении» он виден как взнос владельца с пометкой «Начальный остаток кассы».
          </div>
        </>
      )}

      {modal && (
        <Modal
          title={modal.mode === 'edit' ? 'Изменить начальный остаток' : 'Новый начальный остаток'}
          onClose={() => setModal(null)}
          footer={
            <>
              <button className="btn btn-secondary" type="button" onClick={() => setModal(null)}>Отмена</button>
              <button className="btn btn-primary" type="button" onClick={save} disabled={saving}>
                {saving ? 'Сохранение...' : 'Сохранить'}
              </button>
            </>
          }
        >
          {formError && <div className="alert alert-error">{formError}</div>}
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Кто</label>
              <select
                className="form-select"
                value={form.kind}
                disabled={modal.mode === 'edit' && toNumber(modal.row.payments_count) > 0}
                onChange={(e) => setForm(prev => ({
                  ...prev,
                  kind: e.target.value,
                  counterparty_id: e.target.value.split(':')[0] === prev.kind.split(':')[0] ? prev.counterparty_id : '',
                }))}
              >
                {KIND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">{LABELS[formType] || 'Контрагент'}</label>
              <select
                className="form-select"
                value={form.counterparty_id}
                disabled={modal.mode === 'edit' && toNumber(modal.row.payments_count) > 0}
                onChange={(e) => setForm(prev => ({ ...prev, counterparty_id: e.target.value }))}
              >
                <option value="">Выберите</option>
                {counterpartyOptions.map(item => (
                  <option key={item.id} value={String(item.id)}>{item.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Дата начала учёта</label>
              <input className="form-input" type="date" value={form.date} onChange={(e) => setForm(prev => ({ ...prev, date: e.target.value }))} />
            </div>
            <div className="form-group">
              <label className="form-label">Сумма, $</label>
              <input className="form-input" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm(prev => ({ ...prev, amount: e.target.value }))} />
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Комментарий</label>
            <input className="form-input" value={form.comment} onChange={(e) => setForm(prev => ({ ...prev, comment: e.target.value }))} />
          </div>
          {modal.mode === 'edit' && toNumber(modal.row.paid) > 0 && (
            <div className="alert alert-info">Уже оплачено {fmt(modal.row.paid)}. Сумму нельзя сделать меньше оплаченного.</div>
          )}
        </Modal>
      )}

      {toDelete && (
        <ConfirmModal
          message={`Удалить начальный остаток «${toDelete.counterparty_name}» на ${fmt(toDelete.amount)}?`}
          onConfirm={confirmDelete}
          onCancel={() => setToDelete(null)}
        />
      )}
    </div>
  )
}

import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMoney } from '../../utils/format';
import { getMockWorkersForMonth, MOCK_WORKER_MONTHS } from '../../utils/mockWorkforce';

const WORKER_COLORS = ['#2F6D54', '#BD5D37', '#5273A5', '#9D6F1C', '#895C95'];
const WORKERS = getMockWorkersForMonth(MOCK_WORKER_MONTHS[0].id);

const chartData = MOCK_WORKER_MONTHS.map(month => {
  const point: Record<string, string | number> = { month: month.shortLabel };
  for (const worker of getMockWorkersForMonth(month.id)) {
    point[worker.id] = worker.revenue;
  }
  return point;
});

export function WorkerPerformanceChart() {
  return (
    <div className="reports-worker-chart">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
          <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" />
          <XAxis
            dataKey="month"
            tickLine={false}
            axisLine={{ stroke: 'var(--border)' }}
            minTickGap={12}
          />
          <YAxis
            tickFormatter={value => new Intl.NumberFormat('es-CO', {
              notation: 'compact',
              maximumFractionDigits: 1,
            }).format(Number(value))}
            tickLine={false}
            axisLine={false}
            width={48}
          />
          <Tooltip
            labelFormatter={label => `Mes: ${String(label).replace('*', '')}`}
            formatter={(value, name) => [
              formatMoney(Number(value ?? 0) * 100),
              WORKERS.find(worker => worker.id === String(name))?.name ?? String(name),
            ]}
            contentStyle={{
              borderColor: 'var(--border)',
              borderRadius: 'var(--radius)',
              background: 'var(--bg-surface)',
              color: 'var(--text-primary)',
            }}
          />
          <Legend formatter={value => WORKERS.find(worker => worker.id === String(value))?.name ?? String(value)} />
          {WORKERS.map((worker, index) => (
            <Line
              key={worker.id}
              type="monotone"
              dataKey={worker.id}
              name={worker.id}
              stroke={WORKER_COLORS[index % WORKER_COLORS.length]}
              strokeWidth={2.2}
              dot={false}
              activeDot={{ r: 4 }}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

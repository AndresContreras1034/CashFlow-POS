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
import { remScale } from '../../utils/remScale';

const WORKER_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];

export interface WorkerTrendPoint {
  label: string;
  series: { id: string; name: string; value: number }[];
}

interface WorkerPerformanceChartProps {
  data: WorkerTrendPoint[];
}

export function WorkerPerformanceChart({ data }: WorkerPerformanceChartProps) {
  const workers = [...new Map(data.flatMap(point => point.series).map(worker => [worker.id, worker])).values()];
  const chartData = data.map(point => ({
    month: point.label,
    ...Object.fromEntries(point.series.map(worker => [worker.id, worker.value])),
  }));
  const workerName = (id: string) => workers.find(worker => worker.id === id)?.name ?? id;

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
            }).format(Number(value) / 100)}
            tickLine={false}
            axisLine={false}
            width={remScale(48)}
          />
          <Tooltip
            labelFormatter={label => `Mes: ${String(label)}`}
            formatter={(value, name) => [formatMoney(Number(value ?? 0)), workerName(String(name))]}
            contentStyle={{
              borderColor: 'var(--border)',
              borderRadius: 'var(--radius)',
              background: 'var(--bg-surface)',
              color: 'var(--text-primary)',
            }}
          />
          <Legend formatter={value => workerName(String(value))} />
          {workers.map((worker, index) => (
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

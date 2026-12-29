import { useState, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, Legend, ResponsiveContainer, TooltipProps } from 'recharts';
import { Activity, Heart, Droplet, Weight, TrendingUp, TrendingDown, AlertTriangle, BarChart3, LineChart as LineChartIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mockPatients, mockVitalReadings, getPatientWithUpdates } from '@/lib/mock-data';
import { useDataSync } from '@/hooks/use-data-sync';

type ChartType = 'line' | 'bar';

export function HealthTrackerView() {
  const [selectedPatientId, setSelectedPatientId] = useState(mockPatients[0].id);
  const [glucoseChartType, setGlucoseChartType] = useState<ChartType>('bar');
  const [bpChartType, setBpChartType] = useState<ChartType>('line');
  const syncKey = useDataSync();

  const selectedPatient = useMemo(() => {
    const patient = mockPatients.find((p) => p.id === selectedPatientId);
    return patient ? getPatientWithUpdates(patient) : undefined;
  }, [selectedPatientId, syncKey]);
  
  // Get all vitals for selected patient sorted by date
  const patientVitals = mockVitalReadings
    .filter((v) => v.patientId === selectedPatientId)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  const bloodPressureData = patientVitals.map((v) => ({
    date: new Date(v.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    fullDate: v.date,
    systolic: v.bloodPressureSystolic || 0,
    diastolic: v.bloodPressureDiastolic || 0,
    notes: v.notes,
    clinicianComments: v.clinicianComments,
  }));

  const glucoseData = patientVitals
    .filter((v) => v.glucose)
    .map((v) => ({
      date: new Date(v.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      fullDate: v.date,
      glucose: v.glucose || 0,
      notes: v.notes,
      clinicianComments: v.clinicianComments,
      severity: (v.glucose || 0) > 200 ? 'high' : (v.glucose || 0) > 180 ? 'elevated' : 'normal',
    }));

  const heartRateData = patientVitals
    .filter((v) => v.heartRate)
    .map((v) => ({
      date: new Date(v.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      fullDate: v.date,
      heartRate: v.heartRate || 0,
      notes: v.notes,
    }));

  const weightData = patientVitals
    .filter((v) => v.weight)
    .map((v) => ({
      date: new Date(v.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      fullDate: v.date,
      weight: v.weight || 0,
      notes: v.notes,
    }));

  const latestVital = patientVitals[patientVitals.length - 1];
  const previousVital = patientVitals[patientVitals.length - 2];

  // Calculate trends
  const calculateTrend = (current: number | undefined, previous: number | undefined) => {
    if (!current || !previous) return null;
    const change = current - previous;
    const percentChange = ((change / previous) * 100).toFixed(1);
    return {
      direction: change > 0 ? 'up' : 'down',
      value: Math.abs(parseFloat(percentChange)),
      change: Math.abs(change),
    };
  };

  const bpTrend = calculateTrend(latestVital?.bloodPressureSystolic, previousVital?.bloodPressureSystolic);
  const glucoseTrend = calculateTrend(latestVital?.glucose, previousVital?.glucose);
  const heartRateTrend = calculateTrend(latestVital?.heartRate, previousVital?.heartRate);
  const weightTrend = calculateTrend(latestVital?.weight, previousVital?.weight);

  // Custom tooltip component
  const CustomTooltip = ({ active, payload, label }: TooltipProps<number, string>) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="bg-white border border-[#E0E0E0] rounded-lg p-4 shadow-lg">
          <p className="font-semibold text-[#2C2C2C] mb-2">{label}</p>
          {payload.map((entry, index) => (
            <div key={index} className="flex items-center gap-2 mb-1">
              <div className="w-3 h-3 rounded-full" style={{ backgroundColor: entry.color }} />
              <span className="text-sm text-[#6B6B6B]">{entry.name}:</span>
              <span className="text-sm font-medium text-[#2C2C2C]">{entry.value}</span>
            </div>
          ))}
          {data.notes && (
            <div className="mt-2 pt-2 border-t border-[#E0E0E0]">
              <p className="text-xs text-[#6B6B6B] italic">Note: {data.notes}</p>
            </div>
          )}
          {data.clinicianComments && (
            <div className="mt-1">
              <p className="text-xs text-[#7BA68C] font-medium">Clinician: {data.clinicianComments}</p>
            </div>
          )}
        </div>
      );
    }
    return null;
  };

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="flex flex-wrap gap-4 items-center">
        <Select value={selectedPatientId} onValueChange={setSelectedPatientId}>
          <SelectTrigger className="w-64">
            <SelectValue placeholder="Select patient" />
          </SelectTrigger>
          <SelectContent>
            {mockPatients.map((patient) => (
              <SelectItem key={patient.id} value={patient.id}>
                {patient.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Current Vitals Summary with Trends */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <Card className="hover:shadow-lg hover:border-[#7BA68C] transition-all duration-300 border border-[#E0E0E0]">
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-3">
              <div className="flex-1">
                <p className="text-sm text-[#6B6B6B] mb-1">Blood Pressure</p>
                <p className="text-2xl font-bold text-[#2C2C2C]">
                  {latestVital?.bloodPressureSystolic}/{latestVital?.bloodPressureDiastolic}
                </p>
                <p className="text-xs text-[#6B6B6B] mt-1">mmHg</p>
              </div>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger>
                    <div className="bg-[#D75B5B]/20 p-3 rounded-lg">
                      <Heart className="h-6 w-6 text-[#D75B5B]" />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="text-xs">Normal: 90-120 / 60-80 mmHg</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            {bpTrend && (
              <div className={cn(
                "flex items-center gap-1 text-xs font-medium",
                bpTrend.direction === 'up' ? 'text-[#D75B5B]' : 'text-[#5BB46C]'
              )}>
                {bpTrend.direction === 'up' ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                <span>{bpTrend.direction === 'up' ? '+' : '-'}{bpTrend.change} ({bpTrend.value}%)</span>
              </div>
            )}
            {latestVital?.flagged && (
              <Badge className="bg-[#D75B5B] text-white mt-2">
                <AlertTriangle className="h-3 w-3 mr-1" />
                Above threshold
              </Badge>
            )}
          </CardContent>
        </Card>

        <Card className="hover:shadow-lg hover:border-[#7BA68C] transition-all duration-300 border border-[#E0E0E0]">
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-3">
              <div className="flex-1">
                <p className="text-sm text-[#6B6B6B] mb-1">Heart Rate</p>
                <p className="text-2xl font-bold text-[#2C2C2C]">{latestVital?.heartRate}</p>
                <p className="text-xs text-[#6B6B6B] mt-1">bpm</p>
              </div>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger>
                    <div className="bg-[#E67E7E]/20 p-3 rounded-lg">
                      <Activity className="h-6 w-6 text-[#E67E7E]" />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="text-xs">Normal: 60-100 bpm</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            {heartRateTrend && (
              <div className={cn(
                "flex items-center gap-1 text-xs font-medium",
                heartRateTrend.direction === 'up' ? 'text-[#D75B5B]' : 'text-[#5BB46C]'
              )}>
                {heartRateTrend.direction === 'up' ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                <span>{heartRateTrend.direction === 'up' ? '+' : '-'}{heartRateTrend.change} ({heartRateTrend.value}%)</span>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="hover:shadow-lg hover:border-[#7BA68C] transition-all duration-300 border border-[#E0E0E0]">
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-3">
              <div className="flex-1">
                <p className="text-sm text-[#6B6B6B] mb-1">Blood Glucose</p>
                <p className="text-2xl font-bold text-[#2C2C2C]">{latestVital?.glucose}</p>
                <p className="text-xs text-[#6B6B6B] mt-1">mg/dL</p>
              </div>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger>
                    <div className="bg-[#7BA68C]/20 p-3 rounded-lg">
                      <Droplet className="h-6 w-6 text-[#7BA68C]" />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="text-xs">Fasting: 70-100 mg/dL</p>
                    <p className="text-xs">Target: &lt;180 mg/dL</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            {glucoseTrend && (
              <div className={cn(
                "flex items-center gap-1 text-xs font-medium",
                glucoseTrend.direction === 'up' ? 'text-[#D75B5B]' : 'text-[#5BB46C]'
              )}>
                {glucoseTrend.direction === 'up' ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                <span>{glucoseTrend.direction === 'up' ? '+' : '-'}{glucoseTrend.change} ({glucoseTrend.value}%)</span>
              </div>
            )}
            {latestVital?.glucose && latestVital.glucose > 200 && (
              <Badge className="bg-[#D75B5B] text-white mt-2">
                <AlertTriangle className="h-3 w-3 mr-1" />
                Elevated
              </Badge>
            )}
          </CardContent>
        </Card>

        <Card className="hover:shadow-lg hover:border-[#7BA68C] transition-all duration-300 border border-[#E0E0E0]">
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-3">
              <div className="flex-1">
                <p className="text-sm text-[#6B6B6B] mb-1">Weight</p>
                <p className="text-2xl font-bold text-[#2C2C2C]">{latestVital?.weight}</p>
                <p className="text-xs text-[#6B6B6B] mt-1">lbs</p>
              </div>
              <div className="bg-[#E0A25B]/20 p-3 rounded-lg">
                <Weight className="h-6 w-6 text-[#E0A25B]" />
              </div>
            </div>
            {weightTrend && (
              <div className={cn(
                "flex items-center gap-1 text-xs font-medium",
                weightTrend.direction === 'up' ? 'text-[#E0A25B]' : 'text-[#5BB46C]'
              )}>
                {weightTrend.direction === 'up' ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                <span>{weightTrend.direction === 'up' ? '+' : '-'}{weightTrend.change} lbs ({weightTrend.value}%)</span>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="hover:shadow-md transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-[#2C2C2C]">Blood Pressure Trend</CardTitle>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={bpChartType === 'line' ? 'default' : 'outline'}
                onClick={() => setBpChartType('line')}
                className={cn(bpChartType === 'line' && "bg-[#7BA68C] hover:bg-[#61846F]")}
              >
                <LineChartIcon className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant={bpChartType === 'bar' ? 'default' : 'outline'}
                onClick={() => setBpChartType('bar')}
                className={cn(bpChartType === 'bar' && "bg-[#7BA68C] hover:bg-[#61846F]")}
              >
                <BarChart3 className="h-4 w-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-6">
            <ResponsiveContainer width="100%" height={300}>
              {bpChartType === 'line' ? (
                <LineChart data={bloodPressureData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E0E0E0" />
                  <XAxis dataKey="date" stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <YAxis stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <RechartsTooltip content={<CustomTooltip />} />
                  <Legend />
                  <Line type="monotone" dataKey="systolic" stroke="#D75B5B" strokeWidth={2} name="Systolic" dot={{ r: 4 }} activeDot={{ r: 6 }} />
                  <Line type="monotone" dataKey="diastolic" stroke="#7BA68C" strokeWidth={2} name="Diastolic" dot={{ r: 4 }} activeDot={{ r: 6 }} />
                </LineChart>
              ) : (
                <BarChart data={bloodPressureData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E0E0E0" />
                  <XAxis dataKey="date" stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <YAxis stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <RechartsTooltip content={<CustomTooltip />} />
                  <Legend />
                  <Bar dataKey="systolic" fill="#D75B5B" name="Systolic" />
                  <Bar dataKey="diastolic" fill="#7BA68C" name="Diastolic" />
                </BarChart>
              )}
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="hover:shadow-md transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-[#2C2C2C]">Blood Glucose Levels</CardTitle>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={glucoseChartType === 'line' ? 'default' : 'outline'}
                onClick={() => setGlucoseChartType('line')}
                className={cn(glucoseChartType === 'line' && "bg-[#7BA68C] hover:bg-[#61846F]")}
              >
                <LineChartIcon className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant={glucoseChartType === 'bar' ? 'default' : 'outline'}
                onClick={() => setGlucoseChartType('bar')}
                className={cn(glucoseChartType === 'bar' && "bg-[#7BA68C] hover:bg-[#61846F]")}
              >
                <BarChart3 className="h-4 w-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-6">
            <ResponsiveContainer width="100%" height={300}>
              {glucoseChartType === 'bar' ? (
                <BarChart data={glucoseData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E0E0E0" />
                  <XAxis dataKey="date" stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <YAxis stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <RechartsTooltip content={<CustomTooltip />} />
                  <Legend />
                  <Bar dataKey="glucose" name="Glucose (mg/dL)" fill="#7BA68C" />
                </BarChart>
              ) : (
                <LineChart data={glucoseData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E0E0E0" />
                  <XAxis dataKey="date" stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <YAxis stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                  <RechartsTooltip content={<CustomTooltip />} />
                  <Legend />
                  <Line type="monotone" dataKey="glucose" stroke="#7BA68C" strokeWidth={2} name="Glucose (mg/dL)" dot={{ r: 4 }} activeDot={{ r: 6 }} />
                </LineChart>
              )}
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="hover:shadow-md transition-shadow">
          <CardHeader>
            <CardTitle className="text-[#2C2C2C]">Heart Rate Monitoring</CardTitle>
          </CardHeader>
          <CardContent className="p-6">
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={heartRateData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E0E0E0" />
                <XAxis dataKey="date" stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                <YAxis stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                <RechartsTooltip content={<CustomTooltip />} />
                <Legend />
                <Line type="monotone" dataKey="heartRate" stroke="#E67E7E" strokeWidth={2} name="Heart Rate (bpm)" dot={{ r: 4 }} activeDot={{ r: 6 }} />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="hover:shadow-md transition-shadow">
          <CardHeader>
            <CardTitle className="text-[#2C2C2C]">Weight Tracking</CardTitle>
          </CardHeader>
          <CardContent className="p-6">
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={weightData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E0E0E0" />
                <XAxis dataKey="date" stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                <YAxis stroke="#6B6B6B" style={{ fontSize: '12px' }} />
                <RechartsTooltip content={<CustomTooltip />} />
                <Legend />
                <Line type="monotone" dataKey="weight" stroke="#E0A25B" strokeWidth={2} name="Weight (lbs)" dot={{ r: 4 }} activeDot={{ r: 6 }} />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

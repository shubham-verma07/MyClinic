import { useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { SlidePanel } from '@/components/ui/slide-panel';
import { EmptyState } from '@/components/ui/empty-state';
import { Search, ChevronLeft, ChevronRight, ArrowUpDown, AlertTriangle, Calendar, Users } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Patient } from '@/lib/mock-data';

interface PatientsTableProps {
  patients: Patient[];
  onViewPatient: (patient: Patient) => void;
}

export function PatientsTable({ patients, onViewPatient }: PatientsTableProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [sortField, setSortField] = useState<keyof Patient>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const itemsPerPage = 10;

  const filteredPatients = patients.filter((patient) => {
    const matchesSearch = patient.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      patient.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
      patient.assignedProvider.toLowerCase().includes(searchTerm.toLowerCase()) ||
      patient.primaryCondition.toLowerCase().includes(searchTerm.toLowerCase()) ||
      patient.phone.includes(searchTerm);
    const matchesStatus = statusFilter === 'all' || patient.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const sortedPatients = [...filteredPatients].sort((a, b) => {
    const aValue = a[sortField];
    const bValue = b[sortField];
    if (aValue < bValue) return sortDirection === 'asc' ? -1 : 1;
    if (aValue > bValue) return sortDirection === 'asc' ? 1 : -1;
    return 0;
  });

  const totalPages = Math.ceil(sortedPatients.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const paginatedPatients = sortedPatients.slice(startIndex, startIndex + itemsPerPage);

  const handleSort = (field: keyof Patient) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };



  const statusColors = {
    Active: 'bg-[#5BB46C] text-white hover:bg-[#4A9559]',
    Inactive: 'bg-[#E0E0E0] text-[#6B6B6B] hover:bg-[#D0D0D0]',
    'High-Risk': 'bg-[#D75B5B] text-white hover:bg-[#C74B4B]',
  };

  // Check if visit is overdue (more than 90 days)
  const isOverdue = (lastVisit: string) => {
    const daysSinceVisit = Math.floor((Date.now() - new Date(lastVisit).getTime()) / (1000 * 60 * 60 * 24));
    return daysSinceVisit > 90;
  };

  if (filteredPatients.length === 0 && searchTerm) {
    return (
      <EmptyState
        icon={Search}
        title="No patients found"
        description={`No results match "${searchTerm}". Try adjusting your search criteria.`}
        actionLabel="Clear Search"
        onAction={() => setSearchTerm('')}
      />
    );
  }

  return (
    <div className="space-y-4">
      {/* Search and Filter Controls */}
      <div className="flex gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#6B6B6B]" />
          <Input
            placeholder="Search by name, email, condition, or provider..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10"
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-48">
            <SelectValue placeholder="Filter by status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="Active">Active</SelectItem>
            <SelectItem value="High-Risk">High-Risk</SelectItem>
            <SelectItem value="Inactive">Inactive</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      <div className="border rounded-lg border-[#E0E0E0] overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader className="sticky top-0 bg-[#F7F7F7] z-10">
              <TableRow>
                <TableHead className="hover:bg-[#E0E0E0] transition-colors">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => handleSort('name')}
                    className="hover:bg-transparent font-semibold"
                  >
                    Name
                    <ArrowUpDown className="ml-2 h-4 w-4" />
                  </Button>
                </TableHead>
                <TableHead className="hover:bg-[#E0E0E0] transition-colors">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => handleSort('age')}
                    className="hover:bg-transparent font-semibold"
                  >
                    Age
                    <ArrowUpDown className="ml-2 h-4 w-4" />
                  </Button>
                </TableHead>
                <TableHead className="hover:bg-[#E0E0E0] transition-colors font-semibold">Last Visit</TableHead>
                <TableHead className="hover:bg-[#E0E0E0] transition-colors font-semibold">Conditions</TableHead>
                <TableHead className="hover:bg-[#E0E0E0] transition-colors font-semibold">Status</TableHead>
                <TableHead className="hover:bg-[#E0E0E0] transition-colors font-semibold">Provider</TableHead>
                <TableHead className="hover:bg-[#E0E0E0] transition-colors font-semibold">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedPatients.map((patient) => (
                <>
                  <TableRow 
                    key={patient.id} 
                    className={cn(
                      "transition-colors cursor-pointer",
                      expandedRow === patient.id ? "bg-[#7BA68C]/5" : "hover:bg-[#F7F7F7]",
                      patient.status === 'High-Risk' && "border-l-4 border-l-[#D75B5B]"
                    )}
                    onClick={() => setExpandedRow(expandedRow === patient.id ? null : patient.id)}
                  >
                    <TableCell className="font-medium text-[#2C2C2C] hover:text-[#7BA68C]">{patient.name}</TableCell>
                    <TableCell className="text-[#2C2C2C]">{patient.age}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className={cn(isOverdue(patient.lastVisit) && "text-[#D75B5B] font-medium")}>
                          {new Date(patient.lastVisit).toLocaleDateString()}
                        </span>
                        {isOverdue(patient.lastVisit) && (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger>
                                <AlertTriangle className="h-4 w-4 text-[#D75B5B]" />
                              </TooltipTrigger>
                              <TooltipContent>
                                <p className="text-xs">Overdue for follow-up visit</p>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <div className="flex flex-wrap gap-1">
                              <Badge variant="outline" className="text-xs">
                                {patient.primaryCondition}
                              </Badge>
                              {patient.conditions.length > 1 && (
                                <Badge variant="outline" className="text-xs">
                                  +{patient.conditions.length - 1}
                                </Badge>
                              )}
                            </div>
                          </TooltipTrigger>
                          <TooltipContent>
                            <div className="space-y-1">
                              {patient.conditions.map((cond, idx) => (
                                <p key={idx} className="text-xs">• {cond}</p>
                              ))}
                            </div>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </TableCell>
                    <TableCell>
                      <Badge className={cn("transition-colors", statusColors[patient.status])}>
                        {patient.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm text-[#2C2C2C]">{patient.assignedProvider}</TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        size="sm"
                        variant="default"
                        onClick={(e) => {
                          e.stopPropagation();
                          onViewPatient(patient);
                        }}
                        className="bg-[#7BA68C] hover:bg-[#61846F]"
                      >
                        Details
                      </Button>
                    </TableCell>
                  </TableRow>
                  {expandedRow === patient.id && (
                    <TableRow className="bg-[#F7F7F7]">
                      <TableCell colSpan={7} className="p-6">
                        <div className="grid grid-cols-3 gap-6 text-sm">
                          <div>
                            <p className="text-[#6B6B6B] mb-2 font-medium">Contact Information</p>
                            <p>📧 {patient.email}</p>
                            <p>📱 {patient.phone}</p>
                            <p>📍 {patient.address}</p>
                          </div>
                          <div>
                            <p className="text-[#6B6B6B] mb-2 font-medium">Current Medications</p>
                            {patient.medications.slice(0, 3).map((med, idx) => (
                              <p key={idx}>• {med}</p>
                            ))}
                          </div>
                          <div>
                            <p className="text-[#6B6B6B] mb-2 font-medium">Allergies</p>
                            {patient.allergies.length > 0 ? (
                              patient.allergies.map((allergy, idx) => (
                                <p key={idx} className="text-[#D75B5B] font-medium">⚠️ {allergy}</p>
                              ))
                            ) : (
                              <p>No known allergies</p>
                            )}
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between">
        <p className="text-sm text-[#6B6B6B]">
          Showing {startIndex + 1} to {Math.min(startIndex + itemsPerPage, sortedPatients.length)} of{' '}
          {sortedPatients.length} patients
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
            disabled={currentPage === 1}
          >
            <ChevronLeft className="h-4 w-4" />
            Previous
          </Button>
          <span className="flex items-center px-3 text-sm text-[#6B6B6B]">
            Page {currentPage} of {totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
            disabled={currentPage === totalPages}
          >
            Next
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>


    </div>
  );
}

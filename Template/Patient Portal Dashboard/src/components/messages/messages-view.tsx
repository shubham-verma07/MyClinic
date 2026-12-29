import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Mail, Send, Clock, AlertCircle, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mockMessages, mockPatients } from '@/lib/mock-data';
import { useToast } from '@/hooks/use-toast';
import { storage } from '@/lib/storage';

export function MessagesView() {
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [quickReply, setQuickReply] = useState('');
  const [showCompose, setShowCompose] = useState(false);
  const [composeTo, setComposeTo] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeMessage, setComposeMessage] = useState('');
  const [readMessageIds, setReadMessageIds] = useState<Set<string>>(new Set());
  const { toast } = useToast();

  useEffect(() => {
    const stored = storage.getReadMessages();
    setReadMessageIds(new Set(stored));

    const handleStorageChange = () => {
      const updated = storage.getReadMessages();
      setReadMessageIds(new Set(updated));
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  const selectedMessage = mockMessages.find((m) => m.id === selectedMessageId);
  const unreadMessages = mockMessages.filter((m) => !m.read && !readMessageIds.has(m.id)).length;

  const quickReplies = [
    "Thank you for your message. I'll review this and get back to you shortly.",
    "I've reviewed your request. Let's schedule a follow-up appointment to discuss.",
    "Please continue your current medication as prescribed.",
    "I recommend scheduling a visit within the next week.",
  ];

  const getMessagePreview = (content: string) => {
    return content.length > 60 ? content.substring(0, 60) + '...' : content;
  };

  const handleNewMessage = () => {
    setShowCompose(true);
    setSelectedMessageId(null);
    setComposeTo('');
    setComposeSubject('');
    setComposeMessage('');
    
    setTimeout(() => {
      const composeCard = document.querySelector('[data-compose-card]');
      if (composeCard && window.innerWidth < 1024) {
        composeCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 100);
  };

  const handleCancelCompose = () => {
    setShowCompose(false);
    setComposeTo('');
    setComposeSubject('');
    setComposeMessage('');
  };

  return (
    <div className="space-y-3 md:space-y-4">
      {/* Top Button */}
      <div className="flex justify-end">
        <Button 
          type="button" 
          size="sm"
          className="bg-[#7BA68C] hover:bg-[#61846F] text-xs md:text-sm touch-manipulation h-9 md:h-10"
          onClick={handleNewMessage}
        >
          <Send className="mr-1.5 md:mr-2 h-3.5 w-3.5 md:h-4 md:w-4" />
          <span className="hidden sm:inline">New Message</span>
          <span className="sm:hidden">New</span>
        </Button>
      </div>

      {/* Main Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 md:gap-6">
        {/* Message List - Left Side */}
        <Card className="lg:col-span-3 min-h-[300px]">
          <CardHeader>
            <CardTitle className="text-[#2C2C2C] flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span>Inbox</span>
                {unreadMessages > 0 && (
                  <Badge variant="outline" className="text-xs">
                    {unreadMessages} unread
                  </Badge>
                )}
              </div>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-2 md:p-4">
            <ScrollArea className="h-[400px] md:h-[600px] lg:h-[700px] pr-2">
              <div className="space-y-2">
                {mockMessages.map((message) => {
                  const isUnread = !message.read && !readMessageIds.has(message.id);
                  return (
                    <div
                      key={message.id}
                      className={cn(
                        "p-3 border rounded-lg cursor-pointer transition-all",
                        selectedMessageId === message.id
                          ? 'bg-[#7BA68C]/10 border-[#7BA68C] shadow-md'
                          : 'border-[#E0E0E0] hover:bg-[#F7F7F7] hover:border-[#7BA68C]/50',
                        isUnread && 'border-l-4 border-l-[#D75B5B]'
                      )}
                      onClick={() => {
                        setSelectedMessageId(message.id);
                        setShowCompose(false);
                        setQuickReply('');
                      }}
                    >
                      <div className="flex items-start gap-2">
                        <Avatar className="h-8 w-8 flex-shrink-0">
                          <AvatarFallback className="bg-[#7BA68C] text-white text-xs">
                            {message.fromName.split(' ').map(n => n[0]).join('')}
                          </AvatarFallback>
                        </Avatar>
                        
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <p className={cn(
                              "font-medium text-xs truncate",
                              isUnread ? "text-[#2C2C2C]" : "text-[#6B6B6B]"
                            )}>
                              {message.fromName}
                            </p>
                            {isUnread && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger>
                                  <div className="h-2 w-2 rounded-full bg-[#D75B5B]" />
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p className="text-xs">Unread message</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                            )}
                          </div>
                          
                          <p className={cn(
                            "text-xs mb-1 truncate",
                            isUnread ? "font-semibold text-[#2C2C2C]" : "text-[#6B6B6B]"
                          )}>
                            {message.subject}
                          </p>
                          
                          <p className="text-xs text-[#6B6B6B] truncate mb-1">
                            {getMessagePreview(message.content)}
                          </p>
                          
                          <div className="flex items-center gap-1">
                            <Clock className="h-3 w-3 text-[#6B6B6B] flex-shrink-0" />
                            <p className="text-xs text-[#6B6B6B] truncate">
                              {new Date(message.timestamp).toLocaleString('en-US', {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        {/* Message Detail / Compose - Right Side (2 columns) */}
        <Card className="lg:col-span-2 min-h-[300px]" data-compose-card>
          <CardHeader>
            <CardTitle className="text-[#2C2C2C] flex items-center justify-between">
              {showCompose ? 'Compose New Message' : selectedMessage ? 'Message Details' : 'Select a message'}
              {showCompose && (
                <Button 
                  type="button" 
                  variant="ghost" 
                  size="sm"
                  onClick={handleCancelCompose}
                >
                  <X className="h-4 w-4" />
                </Button>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 md:p-6">
            {showCompose ? (
              // Compose Form
              <div className="space-y-4">
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[#2C2C2C]">To</label>
                  <Select value={composeTo} onValueChange={setComposeTo}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select recipient..." />
                    </SelectTrigger>
                    <SelectContent>
                      {mockPatients.map((patient) => (
                        <SelectItem key={patient.id} value={patient.name}>
                          {patient.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[#2C2C2C]">Subject</label>
                  <Input 
                    placeholder="Enter subject..." 
                    value={composeSubject}
                    onChange={(e) => setComposeSubject(e.target.value)}
                  />
                </div>
                <div className="grid gap-2">
                  <label className="text-sm font-medium text-[#2C2C2C]">Message</label>
                  <Textarea 
                    placeholder="Type your message..." 
                    rows={15}
                    value={composeMessage}
                    onChange={(e) => setComposeMessage(e.target.value)}
                  />
                </div>
                <div className="flex gap-2">
                  <Button 
                    type="button" 
                    className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                    disabled={!composeTo.trim() || !composeSubject.trim() || !composeMessage.trim()}
                  >
                    <Send className="mr-2 h-4 w-4" />
                    Send Message
                  </Button>
                  <Button 
                    type="button" 
                    variant="outline"
                    onClick={handleCancelCompose}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : selectedMessage ? (
              // Message Details
              <div className="space-y-4">
                <div className="flex items-center gap-3 p-3 bg-[#F7F7F7] rounded-lg">
                  <Avatar className="h-12 w-12">
                    <AvatarFallback className="bg-[#7BA68C] text-white">
                      {selectedMessage.fromName.split(' ').map(n => n[0]).join('')}
                    </AvatarFallback>
                  </Avatar>
                  <div>
                    <p className="font-semibold text-[#2C2C2C]">{selectedMessage.fromName}</p>
                    <p className="text-xs text-[#6B6B6B]">{selectedMessage.fromName}@email.com</p>
                  </div>
                </div>
                
                <Separator />
                
                <div>
                  <p className="text-sm text-[#6B6B6B] mb-1">Subject</p>
                  <p className="font-medium text-[#2C2C2C]">{selectedMessage.subject}</p>
                </div>
                
                <Separator />
                
                <div>
                  <p className="text-sm text-[#6B6B6B] mb-1">Date</p>
                  <p className="text-sm">{new Date(selectedMessage.timestamp).toLocaleString()}</p>
                </div>
                
                <Separator />
                
                <div className="bg-[#F7F7F7] p-4 rounded-lg">
                  <p className="text-sm text-[#2C2C2C] whitespace-pre-wrap">{selectedMessage.content}</p>
                </div>
                
                <Separator />
                
                {/* Quick Reply Section */}
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 text-[#7BA68C]" />
                    <p className="text-sm font-medium text-[#2C2C2C]">Quick Replies</p>
                  </div>
                  
                  <div className="grid gap-2">
                    {quickReplies.map((reply, idx) => (
                      <Button
                        key={idx}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="justify-start text-left h-auto py-2 text-xs hover:bg-[#7BA68C] hover:text-white whitespace-normal"
                        onClick={() => setQuickReply(reply)}
                      >
                        <span className="break-words">{reply}</span>
                      </Button>
                    ))}
                  </div>
                  
                  <Separator />
                  
                  <div>
                    <p className="text-sm font-medium text-[#2C2C2C] mb-2">Your Reply</p>
                    <Textarea 
                      placeholder="Type your reply or select a quick reply above..." 
                      rows={6}
                      value={quickReply}
                      onChange={(e) => setQuickReply(e.target.value)}
                    />
                  </div>
                  
                  <Button 
                    type="button" 
                    className="w-full bg-[#7BA68C] hover:bg-[#61846F]"
                    disabled={!quickReply.trim()}
                    onClick={() => {
                      if (selectedMessage) {
                        storage.markMessageAsRead(selectedMessage.id);
                        setReadMessageIds(prev => new Set(prev).add(selectedMessage.id));
                      }
                      toast({
                        title: "Reply Sent",
                        description: `Your reply to ${selectedMessage.fromName} has been sent successfully.`,
                      });
                      setQuickReply('');
                    }}
                  >
                    <Send className="mr-2 h-4 w-4" />
                    Send Reply
                  </Button>
                </div>
              </div>
            ) : (
              // Empty State
              <div className="flex flex-col items-center justify-center h-[600px] text-center">
                <Mail className="h-16 w-16 text-[#E0E0E0] mb-4" />
                <p className="text-lg font-medium text-[#2C2C2C] mb-2">No message selected</p>
                <p className="text-sm text-[#6B6B6B]">
                  Select a message from the inbox or compose a new one
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

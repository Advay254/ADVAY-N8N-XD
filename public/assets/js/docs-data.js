/* ADVIX-MD — curl reference data for the Documentation tab.
   Kept as plain data so the renderer (dashboard.js) can build copyable
   curl snippets dynamically against whatever origin the dashboard is
   actually served from. */

window.ADVIX_DOCS = [
  {
    category: 'Send',
    items: [
      { method:'POST', path:'/send/text', body:{ to:'1234567890', text:'Hello from ADVIX-MD', quotedMessageId:null } },
      { method:'POST', path:'/send/image', body:{ to:'1234567890', url:'https://example.com/photo.jpg', caption:'Test image', viewOnce:false } },
      { method:'POST', path:'/send/video', body:{ to:'1234567890', url:'https://example.com/clip.mp4', caption:'Test video', viewOnce:false } },
      { method:'POST', path:'/send/audio', body:{ to:'1234567890', url:'https://example.com/voice.mp3', ptt:true } },
      { method:'POST', path:'/send/document', body:{ to:'1234567890', url:'https://example.com/file.pdf', filename:'Invoice.pdf', mimetype:'application/pdf', caption:'Your invoice' } },
      { method:'POST', path:'/send/reaction', body:{ to:'1234567890', messageId:'MESSAGE_ID', emoji:'EMOJI' } },
      { method:'POST', path:'/send/location', body:{ to:'1234567890', latitude:-1.2921, longitude:36.8219, name:'Nairobi' } },
      { method:'POST', path:'/send/contact', body:{ to:'1234567890', contactName:'Jane Doe', contactPhone:'1234567891' } },
      { method:'POST', path:'/send/poll', body:{ to:'1234567890', question:'Best pizza topping?', options:['Pepperoni','Mushroom','Pineapple'], multiSelect:false } },
      { method:'POST', path:'/send/typing', body:{ to:'1234567890', duration:4000 } },
      { method:'POST', path:'/send/read', body:{ chatId:'1234567890@s.whatsapp.net', messageId:'MESSAGE_ID' } },
    ],
  },
  {
    category: 'Chats',
    items: [
      { method:'GET',    path:'/chats?limit=50&offset=0' },
      { method:'GET',    path:'/chats/1234567890@s.whatsapp.net' },
      { method:'GET',    path:'/chats/1234567890@s.whatsapp.net/messages?limit=20' },
      { method:'POST',   path:'/chats/1234567890@s.whatsapp.net/read', body:{ messageId:'MESSAGE_ID' } },
      { method:'PUT',    path:'/chats/1234567890@s.whatsapp.net/archive', body:{ archive:true } },
      { method:'PUT',    path:'/chats/1234567890@s.whatsapp.net/mute', body:{ mute:true, muteEndTime:null } },
      { method:'PUT',    path:'/chats/1234567890@s.whatsapp.net/pin', body:{ pin:true } },
      { method:'DELETE', path:'/chats/1234567890@s.whatsapp.net' },
    ],
  },
  {
    category: 'Contacts',
    items: [
      { method:'GET',  path:'/contacts?limit=100&offset=0&search=' },
      { method:'GET',  path:'/contacts/blocklist' },
      { method:'GET',  path:'/contacts/1234567890@s.whatsapp.net' },
      { method:'GET',  path:'/contacts/1234567890@s.whatsapp.net/profilepic' },
      { method:'GET',  path:'/contacts/1234567890@s.whatsapp.net/status' },
      { method:'GET',  path:'/contacts/1234567890@s.whatsapp.net/exists' },
      { method:'POST', path:'/contacts/1234567890@s.whatsapp.net/block', body:{ block:true } },
    ],
  },
  {
    category: 'Groups',
    items: [
      { method:'POST',   path:'/groups', body:{ subject:'Project Updates', participants:['1234567890','1234567891'] } },
      { method:'GET',    path:'/groups/GROUP_ID@g.us' },
      { method:'PUT',    path:'/groups/GROUP_ID@g.us/subject', body:{ subject:'New Group Name' } },
      { method:'PUT',    path:'/groups/GROUP_ID@g.us/description', body:{ description:'Updated description' } },
      { method:'POST',   path:'/groups/GROUP_ID@g.us/participants', body:{ participants:['1234567890'], action:'add' } },
      { method:'GET',    path:'/groups/GROUP_ID@g.us/invite' },
      { method:'DELETE', path:'/groups/GROUP_ID@g.us/invite' },
      { method:'PUT',    path:'/groups/GROUP_ID@g.us/settings', body:{ setting:'announcement' } },
      { method:'DELETE', path:'/groups/GROUP_ID@g.us/leave' },
    ],
  },
  {
    category: 'Status (Stories)',
    items: [
      { method:'POST', path:'/status/text', body:{ text:'Closed for the holiday — back Monday!', backgroundColor:'#128C7E' } },
      { method:'POST', path:'/status/image', body:{ url:'https://example.com/photo.jpg', caption:'Optional caption' } },
      { method:'POST', path:'/status/video', body:{ url:'https://example.com/clip.mp4', caption:'Optional caption' } },
      { method:'POST', path:'/status/view', body:{ messageId:'STATUS_MESSAGE_ID', participant:'1234567890@s.whatsapp.net' } },
      { method:'POST', path:'/status/react', body:{ statusOwnerJid:'1234567890@s.whatsapp.net', messageId:'STATUS_MESSAGE_ID', emoji:'EMOJI' } },
      { method:'POST', path:'/status/like', body:{ statusOwnerJid:'1234567890@s.whatsapp.net', messageId:'STATUS_MESSAGE_ID' } },
      { method:'POST', path:'/status/reply', body:{ statusOwnerJid:'1234567890@s.whatsapp.net', messageId:'STATUS_MESSAGE_ID', text:'Nice!' } },
    ],
  },
  {
    category: 'Auto status (viewing and liking)',
    items: [
      { method:'GET', path:'/autostatus/settings' },
      { method:'PUT', path:'/autostatus/settings', body:{ autoView:true, autoLike:true, likeChance:20, maxDelayMinutes:120, activeStartHour:7, activeEndHour:23, timezone:'Africa/Nairobi', ignore:['1234567890'] } },
      { method:'GET', path:'/autostatus/summary' },
      { method:'GET', path:'/autostatus/recent?limit=50' },
    ],
  },
  {
    category: 'Connection info & Health',
    items: [
      { method:'GET',  path:'/health', noAuth:true },
      { method:'GET',  path:'/session' },
      { method:'POST', path:'/session/logout' },
    ],
  },
];

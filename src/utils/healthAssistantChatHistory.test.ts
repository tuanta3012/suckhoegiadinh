import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  loadChatHistory,
  saveChatHistory,
  clearChatHistory,
  ChatMessage,
} from './healthAssistantChatHistory';

describe('healthAssistantChatHistory', () => {
  let storage: Record<string, string> = {};

  beforeEach(() => {
    storage = {};
    const mockLocalStorage = {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
      removeItem: (key: string) => {
        delete storage[key];
      },
      clear: () => {
        storage = {};
      },
    };
    vi.stubGlobal('localStorage', mockLocalStorage);
    vi.stubGlobal('window', { localStorage: mockLocalStorage });
  });

  it('returns empty array when no history stored', () => {
    const history = loadChatHistory('test@example.com', 'mem1');
    expect(history).toEqual([]);
  });

  it('saves and loads chat messages with voice and text turns', () => {
    const messages: ChatMessage[] = [
      {
        id: 'msg-1',
        role: 'user',
        text: 'Xin chào',
        timestamp: '10:00',
        source: 'chat',
      },
      {
        id: 'msg-2',
        role: 'assistant',
        text: 'Chào bạn, tôi có thể giúp gì?',
        timestamp: '10:01',
        source: 'chat',
      },
      {
        id: 'voice-1',
        role: 'user',
        text: 'Kiểm tra đường huyết gần đây',
        timestamp: '10:05',
        source: 'voice',
      },
      {
        id: 'voice-2',
        role: 'assistant',
        text: 'Chỉ số đường huyết mới nhất là 5.6 mmol/L',
        timestamp: '10:06',
        source: 'voice',
      },
    ];

    saveChatHistory('test@example.com', 'mem1', messages);

    const loaded = loadChatHistory('test@example.com', 'mem1');
    expect(loaded).toHaveLength(4);
    expect(loaded[2].source).toBe('voice');
    expect(loaded[3].text).toContain('5.6 mmol/L');
  });

  it('isolates history per member and user email', () => {
    const userAMem1: ChatMessage[] = [
      { role: 'user', text: 'Thành viên 1 của User A' },
    ];
    const userAMem2: ChatMessage[] = [
      { role: 'user', text: 'Thành viên 2 của User A' },
    ];
    const userBMem1: ChatMessage[] = [
      { role: 'user', text: 'Thành viên 1 của User B' },
    ];

    saveChatHistory('userA@test.com', 'mem1', userAMem1);
    saveChatHistory('userA@test.com', 'mem2', userAMem2);
    saveChatHistory('userB@test.com', 'mem1', userBMem1);

    expect(loadChatHistory('userA@test.com', 'mem1')[0].text).toBe('Thành viên 1 của User A');
    expect(loadChatHistory('userA@test.com', 'mem2')[0].text).toBe('Thành viên 2 của User A');
    expect(loadChatHistory('userB@test.com', 'mem1')[0].text).toBe('Thành viên 1 của User B');
  });

  it('strips heavy base64Data from attachments before storing', () => {
    const messages: ChatMessage[] = [
      {
        role: 'user',
        text: 'Xem kết quả xét nghiệm này',
        attachments: [
          {
            id: 'att-1',
            name: 'xet_nghiem.pdf',
            mimeType: 'application/pdf',
            size: 10240,
            base64Data: 'JVBERi0xLjQKJcTl8uXr...veryLongBase64Data...',
            dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK...',
          },
        ],
      },
    ];

    saveChatHistory('test@example.com', 'mem1', messages);

    const loaded = loadChatHistory('test@example.com', 'mem1');
    expect(loaded).toHaveLength(1);
    expect(loaded[0].attachments).toBeDefined();
    expect(loaded[0].attachments![0].name).toBe('xet_nghiem.pdf');
    expect(loaded[0].attachments![0].base64Data).toBeUndefined();
  });

  it('caps max messages to 60 to prevent unbounded growth', () => {
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 80; i++) {
      messages.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        text: `Message ${i}`,
      });
    }

    saveChatHistory('test@example.com', 'mem1', messages);
    const loaded = loadChatHistory('test@example.com', 'mem1');
    expect(loaded).toHaveLength(60);
    expect(loaded[0].text).toBe('Message 20');
    expect(loaded[59].text).toBe('Message 79');
  });

  it('clears history correctly', () => {
    saveChatHistory('test@example.com', 'mem1', [{ role: 'user', text: 'Hello' }]);
    expect(loadChatHistory('test@example.com', 'mem1')).toHaveLength(1);

    clearChatHistory('test@example.com', 'mem1');
    expect(loadChatHistory('test@example.com', 'mem1')).toHaveLength(0);
  });
});

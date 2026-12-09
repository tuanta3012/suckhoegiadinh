import { describe, expect, it } from 'vitest';
import {
  createMedicalSearchQuery,
  compactHealthAssistantHistory,
  filterMedicalAssistantCitations,
  findReferencedFamilyMembers,
  isExplicitOriginalDocumentRequest,
  isMenstrualHealthQuery,
  isPersonalHealthHistoryQuery,
  normalizeHealthAssistantHistory,
} from './healthAssistantContext';

describe('health assistant context', () => {
  const familyMembers = [
    { id: 'm1', name: 'Trương Anh Tuấn' },
    { id: 'm2', name: 'Vũ Thị Tú Anh' },
    { id: 'm3', name: 'Nguyễn Văn Bình' },
    { id: 'm4', name: 'Trương Minh An' },
  ];

  it('keeps only the latest ten valid conversation messages', () => {
    const history = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      text: `message ${index}`,
    }));

    expect(normalizeHealthAssistantHistory([...history, { role: 'system', text: 'ignore' }])).toEqual(
      history.slice(-10),
    );
  });

  it('summarizes older chat turns while retaining the latest topic and within channel limits', () => {
    const history = Array.from({ length: 14 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      text: index === 1
        ? 'Kết quả HbA1c gần nhất là 6,1 phần trăm.'
        : `Trao đổi chủ đề ${index} với chi tiết ${'x'.repeat(250)}`,
    }));

    const chatHistory = compactHealthAssistantHistory(history);
    expect(chatHistory).toHaveLength(10);
    expect(chatHistory[0].text).toContain('Tóm tắt các lượt trao đổi cũ');
    expect(chatHistory[0].text).toContain('HbA1c');
    expect(chatHistory.every((message) => message.text.length <= 1_200)).toBe(true);

    const voiceHistory = compactHealthAssistantHistory(history, {
      maxMessages: 4,
      maxMessageLength: 320,
    });
    expect(voiceHistory).toHaveLength(4);
    expect(voiceHistory[0].text).toContain('Tóm tắt');
    expect(voiceHistory.every((message) => message.text.length <= 320)).toBe(true);
  });

  it('resolves partial and accent-insensitive Vietnamese member names for cross-member queries', () => {
    expect(
      findReferencedFamilyMembers('Huyết áp của Tú Anh là bao nhiêu ', familyMembers).map((m) => m.id),
    ).toEqual(['m2']);
    expect(
      findReferencedFamilyMembers('huyet ap cua tu anh the nao', familyMembers).map((m) => m.id),
    ).toEqual(['m2']);
    expect(
      findReferencedFamilyMembers('Đơn thuốc của Vũ Thị Tú Anh gồm những gì?', familyMembers).map((m) => m.id),
    ).toEqual(['m2']);
    expect(
      findReferencedFamilyMembers('Huyết áp của Tuấn và Tú Anh là bao nhiêu?', familyMembers).map((m) => m.id),
    ).toEqual(['m2', 'm1']);
  });

  it('avoids false positives on common Vietnamese words colliding with given names', () => {
    expect(
      findReferencedFamilyMembers('Huyết áp bình thường là bao nhiêu?', familyMembers),
    ).toEqual([]);
    expect(
      findReferencedFamilyMembers('Ăn uống thế nào để giảm mỡ máu?', familyMembers),
    ).toEqual([]);
    expect(
      findReferencedFamilyMembers('Chỉ số của An gần đây thế nào?', familyMembers).map((m) => m.id),
    ).toEqual(['m4']);
  });

  it('carries over referenced member in follow-up turns unless self-referenced', () => {
    const history = [
      { role: 'user' as const, text: 'Huyết áp của Tú Anh là bao nhiêu?' },
      { role: 'assistant' as const, text: 'Huyết áp gần nhất của Vũ Thị Tú Anh là 115/75 mmHg.' },
    ];
    expect(
      findReferencedFamilyMembers('Vậy còn đường huyết thì sao?', familyMembers, history).map((m) => m.id),
    ).toEqual(['m2']);
    expect(
      findReferencedFamilyMembers('Huyết áp của tôi thì sao?', familyMembers, history),
    ).toEqual([]);
  });

  it('recognizes cross-member measurement queries as personal queries and strips all member names from search queries', () => {
    expect(
      isPersonalHealthHistoryQuery('Huyết áp của Tú Anh là bao nhiêu ', ['Trương Anh Tuấn', 'Vũ Thị Tú Anh']),
    ).toBe(true);
    expect(
      isPersonalHealthHistoryQuery('Nhóm máu của Tú Anh là gì?', ['Trương Anh Tuấn', 'Vũ Thị Tú Anh']),
    ).toBe(true);
    expect(
      createMedicalSearchQuery('Huyết áp của Tú Anh là bao nhiêu ', 'Trương Anh Tuấn', ['Vũ Thị Tú Anh']),
    ).toBe('');

    const medicalQuery = createMedicalSearchQuery(
      'Vũ Thị Tú Anh bị tăng huyết áp nên ăn gì?',
      'Trương Anh Tuấn',
      ['Vũ Thị Tú Anh'],
    );
    expect(medicalQuery).not.toContain('Tú Anh');
    expect(medicalQuery).not.toContain('Vũ Thị Tú Anh');
    expect(medicalQuery).toContain('tăng huyết áp');
  });

  it('keeps requests to find attached original records out of external medical search', () => {
    const question =
      'Tìm đọc hai kết quả xét nghiệm mô bệnh học đính kèm sự kiện Nội soi tiêu hóa ngày 27/11/2026.';

    expect(isPersonalHealthHistoryQuery(question)).toBe(true);
    expect(createMedicalSearchQuery(question)).toBe('');
  });

  it('classifies biopsy and pathology result questions as record lookups, not general explanations', () => {
    expect(isPersonalHealthHistoryQuery('Kết quả sinh thiết của tôi là gì?')).toBe(true);
    expect(isPersonalHealthHistoryQuery('Sinh thiết là gì?')).toBe(false);
  });

  it('requires an explicit request to read original files before allowing document OCR', () => {
    expect(isExplicitOriginalDocumentRequest(
      'Đọc nội dung file kết quả mô bệnh học đính kèm sự kiện Nội soi.',
    )).toBe(true);
    expect(isExplicitOriginalDocumentRequest(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
    )).toBe(false);
    expect(isExplicitOriginalDocumentRequest(
      'Có tài liệu gốc nào gắn với sự kiện Nội soi?',
    )).toBe(false);
  });

  it('removes member identifiers and numeric details from public search queries', () => {
    const query = createMedicalSearchQuery(
      'Email lan@example.com: Nguyễn An có huyết áp 150/90 và cần biết cách xử trí.',
      'Nguyễn An',
    );

    expect(query).not.toContain('Nguyễn An');
    expect(query).not.toContain('lan@example.com');
    expect(query).not.toMatch(/\d/);
    expect(query).toContain('huyết áp');
  });

  it('rejects a grounded answer if any cited source is outside the medical allowlist', () => {
    const result = filterMedicalAssistantCitations([
      { web: { title: 'WHO guidance', uri: 'https://www.who.int/health-topics/example' } },
      { web: { title: 'Unverified advice', uri: 'https://example.com/health' } },
    ]);

    expect(result).toEqual({ citations: [], trusted: false });
  });

  it('accepts and deduplicates citations from approved medical sources', () => {
    const result = filterMedicalAssistantCitations([
      { web: { title: 'WHO guidance', uri: 'https://www.who.int/health-topics/example' } },
      { web: { title: 'Duplicate', uri: 'https://www.who.int/health-topics/example' } },
      { web: { title: 'CDC guidance', uri: 'https://www.cdc.gov/example' } },
    ]);

    expect(result.trusted).toBe(true);
    expect(result.citations).toHaveLength(2);
  });

  it('allows medical search for advisory/medication questions and preserves sanitized history topic on short follow-ups', () => {
    expect(
      isPersonalHealthHistoryQuery('Uống thuốc gì cụ thể?', ['Trương Quang Minh']),
    ).toBe(false);
    expect(
      isPersonalHealthHistoryQuery('Thiếu Vitamin D nên uống thuốc gì, liều tham khảo bao nhiêu?', ['Trương Quang Minh']),
    ).toBe(false);
    expect(
      isPersonalHealthHistoryQuery('Tôi đang uống thuốc gì?', ['Trương Quang Minh']),
    ).toBe(true);
    expect(
      isPersonalHealthHistoryQuery('Đơn thuốc của Vũ Thị Tú Anh gồm những gì?', ['Vũ Thị Tú Anh']),
    ).toBe(true);

    const followUpSearchQuery = createMedicalSearchQuery(
      'Uống thuốc gì cụ thể?',
      'Trương Quang Minh',
      [],
      [
        { role: 'user', text: 'Trương Quang Minh thiếu Vitamin D 15 ng/mL thì nên bổ sung bằng cách nào?' },
        { role: 'assistant', text: 'Có thể bổ sung qua ăn uống, tắm nắng và thực phẩm bổ sung.' },
      ],
    );
    expect(followUpSearchQuery).toContain('Vitamin D');
    expect(followUpSearchQuery).toContain('Uống thuốc gì cụ thể');
    expect(followUpSearchQuery).not.toContain('Trương Quang Minh');
    expect(followUpSearchQuery).not.toMatch(/\d/);
  });

  it('accepts Vertex AI grounding redirect URLs only when the publisher title matches an approved medical domain', () => {
    const approvedRedirect = filterMedicalAssistantCitations([
      {
        web: {
          title: 'ods.od.nih.gov',
          uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE123',
        },
      },
      {
        web: {
          title: 'vinmec.com',
          uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE456',
        },
      },
    ]);
    expect(approvedRedirect.trusted).toBe(true);
    expect(approvedRedirect.citations).toHaveLength(2);

    const unapprovedRedirect = filterMedicalAssistantCitations([
      {
        web: {
          title: 'random-blog.example',
          uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE789',
        },
      },
    ]);
    expect(unapprovedRedirect).toEqual({ citations: [], trusted: false });
  });

  it('classifies personal imaging and ultrasound result checks as personal records rather than web searches', () => {
    expect(
      isPersonalHealthHistoryQuery('Kết quả siêu âm tuyến giáp của An có sao không?', ['Trương Minh An']),
    ).toBe(true);
    expect(
      createMedicalSearchQuery('Kết quả siêu âm tuyến giáp của An có sao không?', 'Trương Minh An'),
    ).toBe('');
    expect(
      isPersonalHealthHistoryQuery('Nội soi dạ dày của tôi gần nhất ra kết quả gì?'),
    ).toBe(true);
    expect(
      isPersonalHealthHistoryQuery('Siêu âm tuyến giáp bình thường kích thước bao nhiêu?'),
    ).toBe(false);
  });

  it('preserves alphanumeric clinical markers like HbA1c, B12, D3, and COVID-19 while stripping personal numbers', () => {
    const query = createMedicalSearchQuery(
      'Nguyễn An có HbA1c và thiếu Vitamin B12, D3 sau COVID-19 thì nên ăn gì, tránh gì, ngày 27/11/2026?',
      'Nguyễn An',
    );

    expect(query).toContain('HbA1c');
    expect(query).toContain('B12');
    expect(query).toContain('D3');
    expect(query).toContain('COVID-19');
    expect(query).not.toContain('Nguyễn An');
    expect(query).not.toContain('27');
    expect(query).not.toContain('2026');
  });

  it('resolves family members by role phrases and detects menstrual queries without nerve false positives', () => {
    const membersWithRoles = [
      { id: 'm1', name: 'Nguyễn Văn Tuấn', role: 'Chồng' },
      { id: 'm2', name: 'Vũ Thị Tú Anh', role: 'Vợ' },
    ];
    expect(
      findReferencedFamilyMembers('Sức khỏe kinh nguyệt của vợ thế nào?', membersWithRoles).map(
        (m) => m.id,
      ),
    ).toEqual(['m2']);
    expect(isMenstrualHealthQuery('Sức khỏe kinh nguyệt thế nào?')).toBe(true);
    expect(isMenstrualHealthQuery('Kỳ gần nhất bắt đầu hôm nào?')).toBe(true);
    expect(isMenstrualHealthQuery('Đau dây thần kinh tọa uống thuốc gì?')).toBe(false);
  });
});

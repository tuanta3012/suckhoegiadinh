import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthEvent } from '../types';
import {
  OCR_BUFFER_MEMBER_NAME,
  excludeOcrBufferMembers,
  extractPatientNameFallbackFromText,
  findDuplicateFamilyMemberPairs,
  findMemberByOcrPatientName,
  findOcrBufferMember,
  hasSameNameMemberConflict,
  isOcrBufferMember,
  isOcrBufferMemberName,
  isOcrSubjectMatchedToMember,
  isRecognizablePatientName,
  sanitizeOcrPatientName,
  shouldReuseEmptyOcrPlaceholder,
} from './ocrSubjectRouting';

const member: FamilyMember = {
  id: 'member-1',
  name: 'Nguyễn Thị Mai',
  driveFolderId: 'raw-folder',
  profileFileId: 'profile-file',
};

const event: HealthEvent = {
  id: 'event-1',
  sourceFileId: 'source-1',
  sourceFileName: 'lab.pdf',
  type: 'test_result',
  title: 'Xét nghiệm máu',
  date: '2026-03-10',
  diagnoses: ['Thiếu máu'],
  medications: [],
  metrics: [{ name: 'Hemoglobin', standardKey: 'HGB', value: 12, unit: 'g/dL' }],
  recordedAt: '2026-03-10T09:00:00.000Z',
};

describe('OCR subject routing', () => {
  it.each(['', '!!!', 'N/A', 'Unknown', 'Chưa rõ họ tên', 'Không xác định', 'Tên bệnh nhân'])(
    'requires manual assignment for an unknown OCR subject label: %s',
    (name) => {
      expect(isRecognizablePatientName(name)).toBe(false);
    },
  );

  it('matches recognized names against existing members regardless of Vietnamese accents', () => {
    expect(findMemberByOcrPatientName('Nguyen Thi Mai', [member]).matched).toEqual(member);
  });

  it('does not auto-match a partial name to a different full name', () => {
    expect(findMemberByOcrPatientName('Tu Anh', [
      { ...member, name: 'Vũ Thị Tú Anh' },
    ]).matched).toBeUndefined();
  });

  it('requires manual confirmation when matching names are ambiguous', () => {
    expect(findMemberByOcrPatientName('Nguyen Thi Mai', [
      member,
      { ...member, id: 'member-2', profileFileId: 'profile-2' },
    ]).matched).toBeUndefined();
  });

  it('keeps close same-date profiles for review and ranks the closest name first', () => {
    const mai: FamilyMember = {
      ...member,
      id: 'mai',
      name: 'Nguyễn Thị Mai',
      birthDate: '1984-05-10',
    };
    const maiLy: FamilyMember = {
      ...member,
      id: 'mai-ly',
      name: 'Nguyễn Thị Mai Ly',
      birthDate: '1984-05-10',
    };

    const result = findMemberByOcrPatientName(
      'Nguyễn Thị Mai',
      [maiLy, mai],
      '1984-05-10',
    );

    expect(result.matched).toBeUndefined();
    expect(result.probableMatches.map((candidate) => candidate.id)).toEqual(['mai', 'mai-ly']);
  });

  it('auto-matches a unique full-name member despite DOB placeholder/typo or gender mismatch, while disambiguating duplicate names', () => {
    const tuAnh: FamilyMember = {
      ...member,
      id: 'm2',
      name: 'Vũ Thị Tú Anh',
      birthDate: '1988-06-15',
      gender: 'female',
    };
    // Clinic placeholder DOB 01/01/YYYY or OCR typo should still match unique Vũ Thị Tú Anh
    expect(findMemberByOcrPatientName('Vũ Thị Tú Anh', [member, tuAnh], '1988-01-01', 'Nữ').matched?.id).toBe('m2');
    // Profile with default 'male' or OCR gender misread should still match unique Vũ Thị Tú Anh
    expect(findMemberByOcrPatientName('Vũ Thị Tú Anh', [{ ...tuAnh, gender: 'male' }], '15/06/1988', 'Nữ').matched?.id).toBe('m2');
    expect(findMemberByOcrPatientName('Vũ Thị Tú Anh', [member, tuAnh], '1989-06-15', 'Nam').matched?.id).toBe('m2');

    // When two family members share the exact same name, DOB & gender must still disambiguate/reject ambiguity
    const olderMai: FamilyMember = { ...member, id: 'mai-1', birthDate: '1980-12-30', gender: 'female' };
    const youngerMai: FamilyMember = { ...member, id: 'mai-2', birthDate: '1995-04-10', gender: 'female' };
    expect(findMemberByOcrPatientName('Nguyen Thi Mai', [olderMai, youngerMai], '1980-12-30', 'Nữ').matched?.id).toBe('mai-1');
    expect(findMemberByOcrPatientName('Nguyen Thi Mai', [olderMai, youngerMai], '1980-01-01', 'Nữ').matched?.id).toBe('mai-1');
    expect(findMemberByOcrPatientName('Nguyen Thi Mai', [olderMai, youngerMai], '1981-12-30', 'Nữ').matched).toBeUndefined();
    expect(findMemberByOcrPatientName('Nguyen Thi Mai', [olderMai, { ...youngerMai, birthDate: '1980-12-30', gender: 'male' }], '30/12/1980', 'Nữ').matched?.id).toBe('mai-1');
  });

  it('can match a member created by an earlier file in the same upload queue', () => {
    const earlierCreatedMember = { ...member, id: 'member-2', name: 'Trần Văn Minh' };
    expect(findMemberByOcrPatientName('Tran Van Minh', [member, earlierCreatedMember]).matched).toEqual(
      earlierCreatedMember,
    );
  });

  it('does not assign a document when OCR did not identify a usable name', () => {
    expect(findMemberByOcrPatientName('Không rõ', [member]).matched).toBeUndefined();
  });

  it('only reuses an empty placeholder for admins, creating a separate profile for members', () => {
    expect(shouldReuseEmptyOcrPlaceholder(true, true)).toBe(true);
    expect(shouldReuseEmptyOcrPlaceholder(false, true)).toBe(false);
    expect(shouldReuseEmptyOcrPlaceholder(true, true, true)).toBe(false);
  });

  it('only confirms a target member when OCR has a matching subject', () => {
    expect(isOcrSubjectMatchedToMember('Nguyen Thi Mai', member, [member])).toBe(true);
    expect(isOcrSubjectMatchedToMember('Tran Van Minh', member, [member])).toBe(false);
    expect(isOcrSubjectMatchedToMember(undefined, member, [member])).toBe(false);
    expect(isOcrSubjectMatchedToMember('Nguyen Thi Mai', member, [
      member,
      { ...member, id: 'member-2', profileFileId: 'profile-2' },
    ])).toBe(false);
  });

  it('matches names preceded by Vietnamese honorifics and labels', () => {
    const family: FamilyMember[] = [
      { ...member, id: 'm1', name: 'Trương Anh Tuấn' },
      { ...member, id: 'm2', name: 'Vũ Thị Tú Anh' },
      { ...member, id: 'm3', name: 'Trương Khánh Chi' },
    ];
    expect(findMemberByOcrPatientName('Ông Trương Anh Tuấn', family).matched?.id).toBe('m1');
    expect(findMemberByOcrPatientName('Bà Vũ Thị Tú Anh', family).matched?.id).toBe('m2');
    expect(findMemberByOcrPatientName('Bé Trương Khánh Chi', family).matched?.id).toBe('m3');
    expect(findMemberByOcrPatientName('Họ tên Trương Anh Tuấn', family).matched?.id).toBe('m1');
  });

  it('matches OCR names with a single character typo when DOB confirms the member', () => {
    const family: FamilyMember[] = [
      { ...member, id: 'm1', name: 'Trương Anh Tuấn', birthDate: '1984-05-10', gender: 'male' },
      { ...member, id: 'm2', name: 'Vũ Thị Tú Anh', birthDate: '1990-03-15', gender: 'female' },
    ];
    expect(findMemberByOcrPatientName(
      'Trương An Tuấn',
      family,
      '1984-05-10',
      'Nam',
    ).matched?.id).toBe('m1');
    expect(findMemberByOcrPatientName(
      'Truong Anh Tuan',
      family,
      '10/05/1984',
      'Nam',
    ).matched?.id).toBe('m1');
  });

  it('auto-matches a unique near-exact name when OCR preserves birth day/month but misreads the year', () => {
    const tuAnh: FamilyMember = {
      ...member,
      id: 'tu-anh',
      name: 'Vũ Thị Tú Anh',
      birthDate: '1981-03-15',
      gender: 'female',
    };

    const result = findMemberByOcrPatientName(
      'VŨ THỊ TÚ ANH',
      [tuAnh],
      '15/03/1983',
      'Nữ',
    );

    expect(result.matched?.id).toBe('tu-anh');
    expect(result.probableMatches).toEqual([]);
  });

  it('does not auto-match same-day/month OCR identity when more than one close profile qualifies', () => {
    const family: FamilyMember[] = [
      { ...member, id: 'tu-anh-1', name: 'Vũ Thị Tú Anh', birthDate: '1981-03-15', gender: 'female' },
      { ...member, id: 'tu-anh-2', name: 'Vũ Thị Tú Anh', birthDate: '1983-03-15', gender: 'female' },
    ];

    expect(findMemberByOcrPatientName(
      'Vũ Thị Tú Anh',
      family,
      '15/03/1984',
      'Nữ',
    ).matched).toBeUndefined();
  });

  it('keeps substantially different birth years under manual review even with an exact name and day/month', () => {
    const tuAnh: FamilyMember = {
      ...member,
      id: 'tu-anh',
      name: 'Vũ Thị Tú Anh',
      birthDate: '1981-03-15',
      gender: 'female',
    };

    expect(findMemberByOcrPatientName(
      'Vũ Thị Tú Anh',
      [tuAnh],
      '15/03/1990',
      'Nữ',
    ).matched).toBeUndefined();
  });

  it('does not auto-create or auto-match a fuzzy name across a conflicting birth year', () => {
    const family: FamilyMember[] = [
      { ...member, id: 'm1', name: 'Trương Anh Tuấn', birthDate: '1984-05-10', gender: 'male' },
    ];
    const result = findMemberByOcrPatientName(
      'Trương Anh Tuân',
      family,
      '1990-05-10',
      'Nam',
    );
    expect(result.matched).toBeUndefined();
    expect(result.probableMatches.map((candidate) => candidate.id)).toEqual(['m1']);
  });

  it('requires confirmation when a near name matches multiple members', () => {
    const family: FamilyMember[] = [
      { ...member, id: 'm1', name: 'Nguyễn Thị Mai', birthDate: '1984-05-10', gender: 'female' },
      { ...member, id: 'm2', name: 'Nguyễn Thị Mai Ly', birthDate: '1984-05-10', gender: 'female' },
    ];
    const result = findMemberByOcrPatientName(
      'Nguyễn Thị Mãi',
      family,
      '1984-05-10',
      'Nữ',
    );
    expect(result.matched).toBeUndefined();
  });

  it('sanitizes prefixes, employee codes, honorifics, and trailing gender/year tags', () => {
    expect(sanitizeOcrPatientName('Ông TRƯƠNG ANH TUẤN (Nam)')).toBe('TRƯƠNG ANH TUẤN');
    expect(sanitizeOcrPatientName('NLĐ: Vũ Thị Tú Anh - 1986')).toBe('Vũ Thị Tú Anh');
    expect(sanitizeOcrPatientName('NV001 - Bé Trương Khánh Chi (Nữ)')).toBe('Trương Khánh Chi');
  });

  it('recovers patient name from pageTexts or notes when Gemini leaves patientName blank', () => {
    const recovered = extractPatientNameFallbackFromText(
      { notes: 'Bệnh nhân khám sức khỏe định kỳ.' },
      ['BỆNH VIỆN ĐẠI HỌC Y HÀ NỘI\nHọ và tên: Ông TRƯƠNG ANH TUẤN  Giới tính: Nam\nNăm sinh: 1984'],
    );
    expect(recovered).toBe('TRƯƠNG ANH TUẤN');
  });

  it('flags same-name conflicts so duplicate profiles are not auto-created on DOB/gender mismatch', () => {
    const existing = [{ ...member, birthDate: '1980-12-30', gender: 'female' as const }];
    expect(hasSameNameMemberConflict('Chị Nguyễn Thị Mai (Nữ)', existing)).toBe(true);
    expect(hasSameNameMemberConflict('Trần Văn Minh', existing)).toBe(false);
  });

  it.each(['Khách hàng', 'Người bệnh', 'Họ và tên', 'Trẻ em'])(
    'treats generic placeholder labels as unrecognized: %s',
    (label) => {
      expect(isRecognizablePatientName(label)).toBe(false);
    },
  );

  it('detects probable duplicate members when names are reordered and birth dates match', () => {
    const quangMinh: FamilyMember = {
      ...member,
      id: 'm-minh',
      name: 'Trương Quang Minh',
      email: 'minhtq411@gmail.com',
      birthDate: '2007-11-04',
      gender: 'male',
    };
    const khanhChi: FamilyMember = {
      ...member,
      id: 'm-chi',
      name: 'Trương Khánh Chi',
      birthDate: '2012-04-30',
      gender: 'female',
    };

    const result = findMemberByOcrPatientName(
      'Minh Truong',
      [quangMinh, khanhChi],
      '2007-11-04',
      'other',
    );

    // Automatically matches because names are reordered ("Minh Truong" vs "Trương Quang Minh") and birth dates match
    expect(result.matched?.id).toBe('m-minh');
    expect(result.probableMatches).toHaveLength(0);
  });

  it('detects duplicate family member pairs in workspace and prioritizes richer profile as primary', () => {
    const quangMinh: FamilyMember = {
      ...member,
      id: 'minh-1',
      name: 'Trương Quang Minh',
      email: 'minhtq411@gmail.com',
      birthDate: '2007-11-04',
      gender: 'male',
    };
    const minhTruong: FamilyMember = {
      ...member,
      id: 'minh-2',
      name: 'Minh Truong',
      birthDate: '2007-11-04',
      gender: 'other',
    };
    const khanhChi: FamilyMember = {
      ...member,
      id: 'chi-1',
      name: 'Trương Khánh Chi',
      birthDate: '2012-04-30',
      gender: 'female',
    };

    const mockProfiles = {
      'minh-1': {
        schemaVersion: 2,
        member: quangMinh,
        timeline: [
          { ...event, id: 'ev-1' },
          { ...event, id: 'ev-2' },
        ],
        sources: [],
        summary: { latestDiagnoses: [], latestMetrics: {} },
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
      'minh-2': {
        schemaVersion: 2,
        member: minhTruong,
        timeline: [],
        sources: [],
        summary: { latestDiagnoses: [], latestMetrics: {} },
        createdAt: '2026-11-02T00:00:00Z',
        updatedAt: '2026-11-02T00:00:00Z',
      },
      'chi-1': {
        schemaVersion: 2,
        member: khanhChi,
        timeline: [{ ...event, id: 'ev-chi' }],
        sources: [],
        summary: { latestDiagnoses: [], latestMetrics: {} },
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
    };

    const pairs = findDuplicateFamilyMemberPairs([quangMinh, khanhChi, minhTruong], mockProfiles as any);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].primary.id).toBe('minh-1'); // Has email, diacritics, more timeline events
    expect(pairs[0].duplicate.id).toBe('minh-2');
    expect(pairs[0].reason).toContain('Cùng ngày sinh 04/11/2007');
  });

  it('does not flag family members with distinct given names sharing the same birthdate or surname', () => {
    const twinsA: FamilyMember = {
      ...member,
      id: 'twin-1',
      name: 'Trương Minh Anh',
      birthDate: '2015-05-20',
      gender: 'female',
    };
    const twinsB: FamilyMember = {
      ...member,
      id: 'twin-2',
      name: 'Trương Minh Khang',
      birthDate: '2015-05-20',
      gender: 'male',
    };
    const pairs = findDuplicateFamilyMemberPairs([twinsA, twinsB], {});
    expect(pairs).toHaveLength(0);
  });

  it('sanitizes and auto-matches complex OCR header strings without prompting unresolved subject modal', () => {
    const familyMembers: FamilyMember[] = [
      {
        id: 'member-truong-anh-tuan',
        name: 'Trương Anh Tuấn',
        driveFolderId: 'f1',
        profileFileId: 'p1',
        birthDate: '1980-12-30',
        gender: 'male',
      },
      {
        id: 'member-vu-thi-tu-anh',
        name: 'Vũ Thị Tú Anh',
        driveFolderId: 'f2',
        profileFileId: 'p2',
        birthDate: '1981-06-08',
        gender: 'female',
      },
    ];

    const rawHeader1 = 'TRƯƠNG ANH TUẤN GIỚI TÍNH: NAM NGÀY SINH: 30/12/1980 ĐIỆN THOẠI: 0942074568 SỐ ĐỊNH DANH: - ĐỊA CHỈ: 46 ĐƯỜNG 81, PHƯỜNG TÂN HƯNG, THÀNH PHỐ HỒ CHÍ MINH MÃ HỒ SƠ: 26020379765 TÊN ĐƠN VỊ: WALKIN';
    expect(sanitizeOcrPatientName(rawHeader1)).toBe('TRƯƠNG ANH TUẤN');
    const result1 = findMemberByOcrPatientName(rawHeader1, familyMembers, '30/12/1980', 'Nam');
    expect(result1.matched?.id).toBe('member-truong-anh-tuan');

    const rawHeader2 = 'VŨ THỊ TÚ ANH (45 tuổi) Cân nặng/Weight: Công ty TNHH Đầu tư Kinh doanh Hạ tầng SCTV, số 32, đường số 5...';
    expect(sanitizeOcrPatientName(rawHeader2)).toBe('VŨ THỊ TÚ ANH');
    const result2 = findMemberByOcrPatientName(rawHeader2, familyMembers);
    expect(result2.matched?.id).toBe('member-vu-thi-tu-anh');
  });

  it('never matches new OCR subjects to unrelated existing members or OCR buffer members', () => {
    const bufferMember: FamilyMember = {
      id: 'buffer-1',
      name: OCR_BUFFER_MEMBER_NAME,
      driveFolderId: 'buf-folder',
      profileFileId: 'buf-profile',
    };
    const existingFamily: FamilyMember[] = [
      { ...member, id: 'tuan', name: 'Trương Anh Tuấn', birthDate: '1980-12-30', gender: 'male' },
      { ...member, id: 'minh', name: 'Trương Quang Minh', birthDate: '2007-11-04', gender: 'male' },
      { ...member, id: 'chi', name: 'Trương Khánh Chi', birthDate: '2012-04-30', gender: 'female' },
      bufferMember,
    ];

    expect(isOcrBufferMember(bufferMember)).toBe(true);
    expect(findOcrBufferMember(existingFamily)?.id).toBe('buffer-1');
    expect(excludeOcrBufferMembers(existingFamily)).toHaveLength(3);

    const routing = findMemberByOcrPatientName('VŨ THỊ TÚ ANH', existingFamily, '1981-03-15', 'Nữ');
    expect(routing.matched).toBeUndefined();
    expect(routing.candidates).toEqual([]);
    expect(routing.probableMatches).toEqual([]);

    // Buffer member itself must never match even if OCR says "Hồ sơ đệm OCR" or "Thành viên mới"
    expect(findMemberByOcrPatientName(OCR_BUFFER_MEMBER_NAME, existingFamily).matched).toBeUndefined();
    expect(hasSameNameMemberConflict(OCR_BUFFER_MEMBER_NAME, existingFamily)).toBe(false);
    expect(findDuplicateFamilyMemberPairs(existingFamily, {})).toHaveLength(0);
  });

  it('does not auto-merge distinct given names sharing surname and middle name when birthDate is missing', () => {
    const binh: FamilyMember = {
      ...member,
      id: 'binh',
      name: 'Nguyễn Văn Bình',
      gender: 'male',
    };
    const routing = findMemberByOcrPatientName('Nguyễn Văn Minh', [binh]);
    expect(routing.matched).toBeUndefined();
  });

  it('correctly classifies OCR buffer names and protects real member names', () => {
    expect(isOcrBufferMemberName('Hồ sơ đệm OCR')).toBe(true);
    expect(isOcrBufferMemberName('Hồ sơ đệm')).toBe(true);
    expect(isOcrBufferMemberName('Thành viên mới')).toBe(true);
    expect(isOcrBufferMemberName('thanh vien dem ocr')).toBe(true);

    expect(isOcrBufferMemberName('Trương Anh Tuấn')).toBe(false);
    expect(isOcrBufferMemberName('Vũ Thị Tú Anh')).toBe(false);
    expect(isOcrBufferMemberName('Trương Quang Minh')).toBe(false);
    expect(isOcrBufferMemberName('Nguyễn Thị Mai')).toBe(false);
  });
});



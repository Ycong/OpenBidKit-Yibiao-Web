// 资信库 API 客户端（公司共享）：react-query 读取快照/事实 + axios 调写接口。
// 图片字节统一通过带 Bearer 的 axios blob 拉取后转 objectURL，避免把 JWT 放进 URL。
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { http } from '../../../shared/api/http';
import type {
  CredentialCertificate,
  CredentialFacts,
  CredentialFactsResponse,
  CredentialImportResult,
  CredentialOtherMaterial,
  CredentialProject,
  CredentialProfile,
  CredentialSnapshot,
} from '../types';

const MP = { headers: { 'Content-Type': 'multipart/form-data' } };

export async function fetchCredentialSnapshot(): Promise<CredentialSnapshot> {
  const { data } = await http.get<CredentialSnapshot>('/credential-library');
  return data;
}

export function useCredentialSnapshot() {
  return useQuery({
    queryKey: ['credential-library', 'snapshot'],
    queryFn: fetchCredentialSnapshot,
  });
}

export async function fetchCredentialFacts(sections?: string[]): Promise<CredentialFactsResponse> {
  const { data } = await http.get<CredentialFactsResponse>('/credential-library/facts', {
    params: sections === undefined ? undefined : { sections: sections.join(',') },
  });
  return data;
}

export function useCredentialFacts() {
  return useQuery({
    queryKey: ['credential-library', 'facts'],
    queryFn: () => fetchCredentialFacts(),
  });
}

export async function saveCredentialProfile(patch: Partial<CredentialProfile>): Promise<CredentialSnapshot> {
  const { data } = await http.put<{ snapshot: CredentialSnapshot }>('/credential-library/profile', patch);
  return data.snapshot;
}

function uploadForm(fieldKey: string, files: File[], customNames?: string[]): FormData {
  const form = new FormData();
  form.append('fieldKey', fieldKey);
  files.forEach((file) => form.append('files', file, file.name));
  if (customNames && customNames.length) form.append('customNames', JSON.stringify(customNames));
  return form;
}

export async function addCredentialImages(
  ownerType: 'profile' | 'employee',
  ownerId: string,
  fieldKey: string,
  files: File[],
  customNames?: string[],
): Promise<CredentialSnapshot> {
  const path = ownerType === 'profile'
    ? '/credential-library/profile/images'
    : `/credential-library/employees/${encodeURIComponent(ownerId)}/images`;
  const { data } = await http.post<{ snapshot: CredentialSnapshot }>(path, uploadForm(fieldKey, files, customNames), MP);
  return data.snapshot;
}

export async function updateCredentialImage(
  imageId: string,
  patch: { customName?: string; sortOrder?: number },
): Promise<CredentialSnapshot> {
  const { data } = await http.patch<{ snapshot: CredentialSnapshot }>(
    `/credential-library/images/${encodeURIComponent(imageId)}`,
    patch,
  );
  return data.snapshot;
}

export async function deleteCredentialImage(imageId: string): Promise<CredentialSnapshot> {
  const { data } = await http.delete<{ snapshot: CredentialSnapshot }>(
    `/credential-library/images/${encodeURIComponent(imageId)}`,
  );
  return data.snapshot;
}

export async function saveCredentialCertificate(
  record: Partial<CredentialCertificate> & { certificateId?: string },
): Promise<CredentialSnapshot> {
  const { certificateId, ...body } = record;
  const request = certificateId
    ? http.patch<{ snapshot: CredentialSnapshot }>(`/credential-library/certificates/${encodeURIComponent(certificateId)}`, body)
    : http.post<{ snapshot: CredentialSnapshot }>('/credential-library/certificates', body);
  return (await request).data.snapshot;
}

export async function deleteCredentialCertificate(id: string): Promise<CredentialSnapshot> {
  const { data } = await http.delete<{ snapshot: CredentialSnapshot }>(
    `/credential-library/certificates/${encodeURIComponent(id)}`,
  );
  return data.snapshot;
}

export async function saveCredentialProject(
  record: Partial<CredentialProject> & { projectId?: string },
): Promise<CredentialSnapshot> {
  const { projectId, ...body } = record;
  const request = projectId
    ? http.patch<{ snapshot: CredentialSnapshot }>(`/credential-library/projects/${encodeURIComponent(projectId)}`, body)
    : http.post<{ snapshot: CredentialSnapshot }>('/credential-library/projects', body);
  return (await request).data.snapshot;
}

export async function deleteCredentialProject(id: string): Promise<CredentialSnapshot> {
  const { data } = await http.delete<{ snapshot: CredentialSnapshot }>(
    `/credential-library/projects/${encodeURIComponent(id)}`,
  );
  return data.snapshot;
}

export async function saveCredentialOtherMaterial(
  record: Partial<CredentialOtherMaterial> & { materialId?: string },
): Promise<CredentialSnapshot> {
  const { materialId, ...body } = record;
  const request = materialId
    ? http.patch<{ snapshot: CredentialSnapshot }>(
      `/credential-library/other-materials/${encodeURIComponent(materialId)}`,
      body,
    )
    : http.post<{ snapshot: CredentialSnapshot }>('/credential-library/other-materials', body);
  return (await request).data.snapshot;
}

export async function deleteCredentialOtherMaterial(id: string): Promise<CredentialSnapshot> {
  const { data } = await http.delete<{ snapshot: CredentialSnapshot }>(
    `/credential-library/other-materials/${encodeURIComponent(id)}`,
  );
  return data.snapshot;
}

export async function addAssetRecordImages(
  library: 'company' | 'project' | 'other',
  itemId: string,
  fieldKey: string,
  files: File[],
  customNames?: string[],
): Promise<CredentialSnapshot> {
  const { data } = await http.post<{ snapshot: CredentialSnapshot }>(
    `/credential-library/assets/${library}/${encodeURIComponent(itemId)}/images`,
    uploadForm(fieldKey, files, customNames),
    MP,
  );
  return data.snapshot;
}

export async function updateAssetRecordImage(
  library: 'company' | 'project' | 'other',
  itemId: string,
  fileId: string,
  patch: { customName?: string; sortOrder?: number },
): Promise<CredentialSnapshot> {
  const { data } = await http.patch<{ snapshot: CredentialSnapshot }>(
    `/credential-library/assets/${library}/${encodeURIComponent(itemId)}/images/${encodeURIComponent(fileId)}`,
    patch,
  );
  return data.snapshot;
}

export async function deleteAssetRecordImage(
  library: 'company' | 'project' | 'other',
  itemId: string,
  fileId: string,
): Promise<CredentialSnapshot> {
  const { data } = await http.delete<{ snapshot: CredentialSnapshot }>(
    `/credential-library/assets/${library}/${encodeURIComponent(itemId)}/images/${encodeURIComponent(fileId)}`,
  );
  return data.snapshot;
}

export async function importCredentialLibrary(
  jsonFile: File,
  images: File[],
): Promise<CredentialImportResult> {
  const form = new FormData();
  form.append('files', jsonFile, jsonFile.name || 'credential-library.json');
  images.forEach((file) => form.append('files', file, (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name));
  const { data } = await http.post<CredentialImportResult>('/credential-library/import', form, MP);
  return data;
}

/** 带鉴权拉取资信库图片并转换为 objectURL；卸载或地址变化时 revoke。 */
export function useCredentialFileUrl(fileUrl: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!fileUrl) {
      setUrl(null);
      return undefined;
    }
    let revoked = false;
    let created: string | null = null;
    http.get(fileUrl, { responseType: 'blob' })
      .then((response) => {
        if (revoked) return;
        created = URL.createObjectURL(response.data as Blob);
        setUrl(created);
      })
      .catch(() => {
        if (!revoked) setUrl(null);
      });
    return () => {
      revoked = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [fileUrl]);
  return url;
}

export type { CredentialFacts };

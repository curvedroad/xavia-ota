import {
  Box,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Text,
  Heading,
  Button,
  Tag,
  HStack,
  IconButton,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  Flex,
  Tooltip,
} from '@chakra-ui/react';
import moment from 'moment';
import { useEffect, useRef, useState } from 'react';
import { SlRefresh } from 'react-icons/sl';

import { ReleasePatch } from '../apiUtils/database/DatabaseInterface';
import Layout from '../components/Layout';
import ProtectedRoute from '../components/ProtectedRoute';
import { showToast } from '../components/toast';

interface Release {
  id: string | null;
  path: string;
  runtimeVersion: string;
  timestamp: string;
  size: number;
  commitHash: string | null;
  commitMessage: string | null;
  channel: 'production' | 'qa';
  storagePresent: boolean;
  updateId: string;
  patches: ReleasePatch[];
}

export default function ReleasesPage() {
  const [releases, setReleases] = useState<Release[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [selectedRelease, setSelectedRelease] = useState<Release | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    fetchReleases();
  }, []);

  const fetchReleases = async () => {
    try {
      const response = await fetch('/api/releases');
      if (!response.ok) {
        throw new Error('Failed to fetch releases');
      }
      const data = await response.json();
      setReleases(data.releases);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch releases');
    } finally {
      setLoading(false);
    }
  };

  return (
    <ProtectedRoute>
      <Layout>
        <Box mx={4}>
          <Flex className="flex-col">
            <HStack>
              <Heading size="lg">Releases</Heading>
              <IconButton
                aria-label="Refresh"
                onClick={fetchReleases}
                variant="solid"
                // colorScheme="blue"
                size="md"
                icon={<SlRefresh />}
              />
            </HStack>

            {loading && <Text>Loading...</Text>}
            {error && <Text color="red.500">{error}</Text>}

            {!loading && !error && (
              <Table variant="simple" size="sm" sx={{ 'th, td': { px: 2 } }}>
                <Thead>
                  <Tr>
                    <Th>Name</Th>
                    <Th>Channel</Th>
                    <Th>Runtime Version</Th>
                    <Th>Commit Hash</Th>
                    <Th>Commit Message</Th>
                    <Th>Timestamp (UTC)</Th>
                    <Th>File Size</Th>
                    <Th>Patches</Th>
                    <Th>Actions</Th>
                  </Tr>
                </Thead>
                <Tbody whiteSpace="nowrap">
                  {releases
                    .sort(
                      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
                    )
                    .map((release, index, sortedReleases) => {
                      const isActive =
                        sortedReleases.findIndex(
                          (candidate) =>
                            candidate.channel === release.channel &&
                            candidate.runtimeVersion === release.runtimeVersion
                        ) === index;
                      return (
                        <Tr key={index}>
                          <Td>{release.path}</Td>
                          <Td>{release.channel}</Td>
                          <Td>{release.runtimeVersion}</Td>
                          <Td>
                            <Tooltip label={release.commitHash}>
                              <Text isTruncated w="10rem">
                                {release.commitHash}
                              </Text>
                            </Tooltip>
                          </Td>
                          <Td>
                            <Tooltip label={release.commitMessage}>
                              <Text isTruncated w="10rem">
                                {release.commitMessage}
                              </Text>
                            </Tooltip>
                          </Td>
                          <Td>{moment(release.timestamp).utc().format('MMM, Do  HH:mm')}</Td>
                          <Td>{formatFileSize(release.size)}</Td>
                          <Td>
                            <PatchSummary release={release} releases={releases} />
                          </Td>
                          <Td justifyItems="center">
                            {isActive ? (
                              <Tag size="lg" colorScheme="green">
                                Active Release
                              </Tag>
                            ) : (
                              <Button
                                variant="solid"
                                colorScheme="orange"
                                size="sm"
                                isDisabled={!release.id}
                                onClick={async () => {
                                  setIsOpen(true);
                                  setSelectedRelease(release);
                                }}>
                                <AlertDialog
                                  isOpen={isOpen}
                                  leastDestructiveRef={cancelRef}
                                  onClose={() => setIsOpen(false)}
                                  isCentered>
                                  <AlertDialogOverlay>
                                    <AlertDialogContent>
                                      <AlertDialogHeader fontSize="lg" fontWeight="bold">
                                        Rollback Release
                                      </AlertDialogHeader>

                                      <AlertDialogBody>
                                        Are you sure you want to rollback to this release?
                                        <Tag
                                          size="lg"
                                          colorScheme="green"
                                          mt={4}
                                          padding={4}
                                          className="w-full">
                                          <Text fontSize="sm">
                                            Commit Hash: {selectedRelease?.commitHash}
                                          </Text>
                                        </Tag>
                                        <Tag size="lg" colorScheme="orange" mt={4} padding={4}>
                                          <Text fontSize="sm">
                                            This will promote this release to be the active release
                                            with a new timestamp.
                                          </Text>
                                        </Tag>
                                      </AlertDialogBody>

                                      <AlertDialogFooter>
                                        <Button ref={cancelRef} onClick={() => setIsOpen(false)}>
                                          Cancel
                                        </Button>
                                        <Button
                                          colorScheme="red"
                                          onClick={async () => {
                                            const response = await fetch('/api/rollback', {
                                              method: 'POST',
                                              headers: {
                                                'Content-Type': 'application/json',
                                              },
                                              body: JSON.stringify({
                                                releaseId: selectedRelease?.id,
                                              }),
                                            });

                                            if (!response.ok) {
                                              throw new Error('Rollback failed');
                                            }

                                            showToast('Rollback successful', 'success');
                                            fetchReleases();
                                            setIsOpen(false);
                                          }}
                                          ml={3}>
                                          Rollback
                                        </Button>
                                      </AlertDialogFooter>
                                    </AlertDialogContent>
                                  </AlertDialogOverlay>
                                </AlertDialog>
                                Rollback to this release
                              </Button>
                            )}
                          </Td>
                        </Tr>
                      );
                    })}
                </Tbody>
              </Table>
            )}
          </Flex>
        </Box>
      </Layout>
    </ProtectedRoute>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function PatchSummary({ release, releases }: { release: Release; releases: Release[] }) {
  const { patches } = release;
  if (patches.length === 0) return <Text color="gray.500">None</Text>;

  const count = (platform: string) => patches.filter((p) => p.platform === platform).length;
  const details = patches.map(({ platform, baseUpdateId, size, fullSize }) => {
    const base = releases.find(
      (r) =>
        r.updateId === baseUpdateId &&
        r.channel === release.channel &&
        r.runtimeVersion === release.runtimeVersion
    );
    const name = base?.path.split('/').pop()?.replace('.zip', '') ?? baseUpdateId;
    const saved = Math.round((1 - size / fullSize) * 100);
    return `${platform} from ${name}: ${formatFileSize(size)} / ${formatFileSize(
      fullSize
    )} (-${saved}%)`;
  });

  return (
    <Tooltip label={details.join('\n')} whiteSpace="pre" maxW="none">
      <Text>
        iOS {count('ios')} · Android {count('android')}
      </Text>
    </Tooltip>
  );
}
